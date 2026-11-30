// Memoria de la entrevista (§5): historial completo en IndexedDB, pero al modelo solo va una VENTANA
// deslizante de los últimos turnos (presupuesto de tokens) más un RESUMEN incremental de lo que salió de la
// ventana. El resumen por defecto es extractivo y determinista (barato en CPU y sin inventar): datos que la
// persona dijo de sí misma, temas y preguntas ya hechas. Con un proveedor externo se puede pedir un resumen
// abstractivo (opcional). La recuperación semántica no está activada (ver limitaciones).
import { leer, guardar, borrar, claves } from '../persistence/idb.js';

/** Estimación de tokens (≈ 3,6 caracteres por token en español con BPE). Solo para presupuestar la ventana. */
export const tokensAprox = (s) => Math.ceil(String(s || '').length / 3.6);

const VACIAS = new Set('a al algo algunas algunos ante antes como con contra cual cuando de del desde donde durante e el ella ellas ellos en entre era eres es esa esas ese eso esos esta estas este esto estos fue ha hay la las le les lo los más me mi mis mucho muy nada ni no nos nosotros o os otra otro para pero poco por porque que qué quien se sea ser si sí sin sobre su sus también te tengo ti tiene todo tu tus un una uno unos usted y ya yo bien bueno hola gracias puedes puede cómo cuál dónde quiero sabes hacer hace soy estoy'.split(' '));

export class MemoriaSesion {
  /** @param {{sesionId:string, personaId:string, ventanaTokens?:number, maxTurnos?:number}} o */
  constructor({ sesionId, personaId, ventanaTokens = 700, maxTurnos = 8 }) {
    this.sesionId = sesionId; this.personaId = personaId;
    this.ventanaTokens = ventanaTokens; this.maxTurnos = maxTurnos;
    /** @type {{rol:'user'|'assistant', texto:string, t:number, meta?:object}[]} */ this.turnos = [];
    this.resumido = 0; // turnos ya incorporados al resumen
    this.hechos = new Map(); this.temas = new Map(); this.preguntas = [];
    this.inicio = Date.now();
    this._guardado = null;
  }

  agregar(rol, texto, meta = {}) {
    const t = String(texto || '').trim();
    if (!t) return;
    this.turnos.push({ rol, texto: t, t: Date.now(), meta });
    this._programarGuardado();
  }

  /**
   * Turnos recientes que caben en el presupuesto. La ventana se desliza POR BLOQUES: cuando se pasa del presupuesto
   * (tokens o turnos) se descarta de golpe hasta quedar en ~la mitad. Así el comienzo del prompt (sistema + resumen
   * + primeros turnos de la ventana) no cambia en cada turno y el modelo local reutiliza su caché KV; si se
   * deslizara turno a turno, cada pregunta obligaría a releer todo el contexto (medido en la entrevista de 5 min).
   */
  ventana() {
    const tok = (a, b) => this.turnos.slice(a, b).reduce((n, t) => n + tokensAprox(t.texto), 0);
    this.inicioVentana = this.inicioVentana || 0;
    const n = this.turnos.length;
    if (tok(this.inicioVentana, n) > this.ventanaTokens || n - this.inicioVentana > this.maxTurnos) {
      let i = this.inicioVentana;
      while (i < n - 1 && (tok(i, n) > this.ventanaTokens * 0.55 || n - i > Math.ceil(this.maxTurnos / 2))) i++;
      this.inicioVentana = i;
    }
    // la ventana debe empezar con la persona usuaria (las plantillas de chat lo esperan)
    while (this.inicioVentana < n && this.turnos[this.inicioVentana].rol === 'assistant') this.inicioVentana++;
    // lo que quedó fuera de la ventana se incorpora al resumen
    for (let i = this.resumido; i < this.inicioVentana; i++) this._resumir(this.turnos[i]);
    this.resumido = Math.max(this.resumido, this.inicioVentana);
    return this.turnos.slice(this.inicioVentana);
  }

  _resumir(turno) {
    const t = turno.texto;
    if (turno.rol === 'user') {
      const patrones = [
        [/\bme llamo ([\p{Lu}][\p{L}]+(?: [\p{Lu}][\p{L}]+)?)/u, 'Se llama'],
        [/\bsoy (?:un |una )?([\p{L} ]{3,40}?)(?:[.,;]|$| y )/u, 'Dice que es'],
        [/\btrabajo (?:en|como) ([\p{L} ]{3,40}?)(?:[.,;]|$| y )/u, 'Trabaja en/como'],
        [/\bestudio ([\p{L} ]{3,40}?)(?:[.,;]|$| y )/u, 'Estudia'],
        [/\bvivo en ([\p{L} ]{3,40}?)(?:[.,;]|$| y )/u, 'Vive en'],
        [/\bme interesa(?:n)? ([\p{L} ]{3,50}?)(?:[.,;]|$)/u, 'Le interesa'],
      ];
      for (const [re, k] of patrones) { const m = re.exec(t); if (m) this.hechos.set(k, m[1].trim()); }
    } else {
      for (const q of t.match(/¿[^?]{6,140}\?/g) || []) { this.preguntas.push(q); if (this.preguntas.length > 6) this.preguntas.shift(); }
    }
    for (const w of t.toLowerCase().match(/[\p{L}]{5,}/gu) || []) if (!VACIAS.has(w)) this.temas.set(w, (this.temas.get(w) || 0) + 1);
  }

  /** Resumen compacto para el prompt (vacío si todo cabe en la ventana). */
  resumen() {
    this.ventana();
    if (!this.resumido) return '';
    const partes = [];
    if (this.hechos.size) partes.push('Sobre la persona: ' + [...this.hechos].map(([k, v]) => `${k} ${v}`).join('; ') + '.');
    const temas = [...this.temas].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([w]) => w);
    if (temas.length) partes.push('Temas tratados: ' + temas.join(', ') + '.');
    if (this.preguntas.length) partes.push('Preguntas que ya hiciste: ' + this.preguntas.slice(-3).join(' ') );
    partes.push(`Turnos anteriores resumidos: ${this.resumido}.`);
    return partes.join('\n');
  }

  _programarGuardado() {
    clearTimeout(this._guardado);
    this._guardado = setTimeout(() => this.guardar().catch(() => {}), 800);
  }

  async guardar() {
    await guardar('sesiones', this.sesionId, { sesionId: this.sesionId, personaId: this.personaId, inicio: this.inicio, turnos: this.turnos, version: 1 });
  }

  static async cargar(sesionId) {
    const d = await leer('sesiones', sesionId);
    if (!d) return null;
    const m = new MemoriaSesion({ sesionId, personaId: d.personaId });
    m.turnos = d.turnos || []; m.inicio = d.inicio;
    return m;
  }

  static async listar() { return claves('sesiones'); }

  /** Borra esta conversación del equipo. */
  async borrar() { clearTimeout(this._guardado); this.turnos = []; this.hechos.clear(); this.temas.clear(); this.preguntas = []; this.resumido = 0; this.inicioVentana = 0; await borrar('sesiones', this.sesionId); }

  /** Transcripción exportable (Markdown). */
  exportar({ nombrePersonaje = 'Personaje' } = {}) {
    const f = (ms) => new Date(ms).toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const lineas = [`# Entrevista con ${nombrePersonaje} (personaje sintético)`, '', `Inicio: ${new Date(this.inicio).toLocaleString('es-PE')}`, ''];
    for (const t of this.turnos) lineas.push(`**${t.rol === 'user' ? 'Tú' : nombrePersonaje}** (${f(t.t)}): ${t.texto}${t.meta?.interrumpido ? ' _[interrumpido]_' : ''}`, '');
    return lineas.join('\n');
  }
}
