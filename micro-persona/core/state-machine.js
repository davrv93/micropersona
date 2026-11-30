// Máquina de estados determinista de la persona (§6).
// Tres máquinas paralelas —audio, conversación y técnica— se alimentan SOLO de eventos reales (VAD, STT, LLM,
// reproducción de audio, teclado, interrupciones). El estado visible de la persona se DERIVA de ellas con una
// prioridad fija; las reacciones breves (asentir, sonreír, sorpresa, interrupción) son transitorios con fin.
// Garantías (probadas en tests/unit/estado.test.mjs): no hay SPEAKING sin audio sonando; no hay THINKING ni
// ANALYZING sin una operación activa; toda transición pertenece a TRANSICIONES.

export const ESTADOS = Object.freeze(['IDLE', 'LISTENING', 'READING', 'LISTENING_NOD', 'THINKING', 'ANALYZING', 'UNDERSTANDING', 'SMILING', 'SURPRISED', 'SPEAKING', 'PAUSING', 'INTERRUPTED']);
export const TECNICOS = Object.freeze(['INICIALIZANDO', 'LISTO', 'ERROR', 'RECONECTANDO', 'FIN']);

/** Definición de cada estado: texto discreto para la interfaz (sin términos técnicos) y duración máxima del transitorio. */
export const DEF_ESTADOS = Object.freeze({
  IDLE: { indicador: 'Disponible', duracionMs: null },
  LISTENING: { indicador: 'En escucha', duracionMs: null },
  READING: { indicador: 'Leyendo', duracionMs: null },
  LISTENING_NOD: { indicador: 'En escucha', duracionMs: 900 },
  THINKING: { indicador: 'Pensando', duracionMs: null },
  ANALYZING: { indicador: 'Procesando lo que dijiste', duracionMs: null },
  UNDERSTANDING: { indicador: 'Entendido', duracionMs: 900 },
  SMILING: { indicador: 'Disponible', duracionMs: 2200 },
  SURPRISED: { indicador: 'Disponible', duracionMs: 1400 },
  SPEAKING: { indicador: 'Hablando', duracionMs: null },
  PAUSING: { indicador: 'Hablando', duracionMs: null },
  INTERRUPTED: { indicador: 'Te escucho', duracionMs: 450 },
});

const TODOS = new Set(ESTADOS);
const menos = (...x) => new Set([...TODOS].filter((e) => !x.includes(e)));
/** Transiciones permitidas. INTERRUPTED solo se alcanza si hay una respuesta activa (generando, por sonar o
 * sonando), lo que comprueba el evento; desde él solo se vuelve a escuchar o a esperar. PAUSING solo existe dentro
 * de una respuesta que ya sonó. */
export const TRANSICIONES = Object.freeze({
  IDLE: menos('IDLE', 'INTERRUPTED', 'PAUSING'),
  LISTENING: menos('LISTENING', 'PAUSING'),
  READING: menos('READING', 'PAUSING', 'LISTENING_NOD'),
  LISTENING_NOD: menos('LISTENING_NOD', 'PAUSING'),
  THINKING: menos('THINKING', 'PAUSING'),
  ANALYZING: menos('ANALYZING', 'PAUSING'),
  UNDERSTANDING: menos('UNDERSTANDING', 'PAUSING'),
  SMILING: menos('SMILING'),
  SURPRISED: menos('SURPRISED'),
  SPEAKING: menos('SPEAKING'),
  PAUSING: menos('PAUSING'),
  INTERRUPTED: menos('INTERRUPTED', 'SPEAKING', 'PAUSING'),
});

const ESCRITURA_MS = 1500;      // «escribiendo» dura esto tras la última tecla
const ESPERA_RESPUESTA_MS = 4000; // tras hablar, con micrófono abierto, se queda atenta esto
const ASENTIR_CADA_MS = 3500;     // como mucho un asentimiento de escucha cada 3,5 s (Hadar et al., 1985: cada pocos segundos)

export class MaquinaEstados {
  /** @param {{onCambio?:(d:{de:string,a:string,tecnico:string,evento:string,t:number})=>void}} [o] */
  constructor({ onCambio } = {}) {
    this.onCambio = onCambio;
    this.tecnico = 'INICIALIZANDO';
    this.audio = { reproduciendo: false, turnoAbierto: false, yaSono: false, finMs: -Infinity };
    this.conv = { usuarioHablando: false, transcribiendo: false, generando: false, primerToken: false, escribioMs: -Infinity, mic: false };
    /** @type {{estado:string, hasta:number, intensidad:number}|null} */ this.transitorio = null;
    this.interrumpiendo = false;
    this.ultimoAsentir = -Infinity;
    this.estado = 'IDLE';
    this.t = 0;
    this.historial = [];
    this.violaciones = [];
  }

  /** Estado de las tres máquinas (para depurar y para el SDK). */
  get maquinas() {
    const a = this.audio, c = this.conv;
    return {
      tecnica: this.tecnico,
      audio: a.reproduciendo ? 'reproduciendo' : a.turnoAbierto ? (a.yaSono ? 'esperando-frase' : 'preparando') : 'detenido',
      conversacion: c.usuarioHablando ? 'persona-habla' : c.transcribiendo ? 'transcribiendo' : c.generando ? (c.primerToken ? 'respondiendo' : 'generando') : a.turnoAbierto ? 'respondiendo' : 'en-espera',
    };
  }

  /**
   * Aplica un evento real y recalcula el estado. Eventos desconocidos lanzan (no se aceptan estados inventados).
   * @param {string} evento @param {any} [d] @param {number} [ahoraMs]
   */
  aplicar(evento, d = {}, ahoraMs = this.t) {
    this.t = ahoraMs;
    const a = this.audio, c = this.conv;
    switch (evento) {
      case 'carga:inicio': this.tecnico = 'INICIALIZANDO'; break;
      case 'carga:lista': this.tecnico = 'LISTO'; break;
      case 'error': this.tecnico = 'ERROR'; break;
      case 'red:caida': this.tecnico = 'RECONECTANDO'; break;
      case 'red:ok': if (this.tecnico === 'RECONECTANDO' || this.tecnico === 'ERROR') this.tecnico = 'LISTO'; break;
      case 'sesion:fin': this.tecnico = 'FIN'; Object.assign(a, { reproduciendo: false, turnoAbierto: false }); Object.assign(c, { usuarioHablando: false, transcribiendo: false, generando: false, mic: false }); this.transitorio = null; break;
      case 'mic:activo': c.mic = true; break;
      case 'mic:inactivo': c.mic = false; c.usuarioHablando = false; break;
      case 'vad:inicio': c.usuarioHablando = true; break;
      case 'vad:fin': c.usuarioHablando = false; c.transcribiendo = !!d.transcribe; break;
      case 'stt:parcial': if (c.usuarioHablando && d.nuevo && ahoraMs - this.ultimoAsentir >= ASENTIR_CADA_MS) { this.ultimoAsentir = ahoraMs; this._transitorio('LISTENING_NOD', ahoraMs, 0.6); } break;
      case 'stt:final': c.transcribiendo = false; break;
      case 'stt:descartado': c.transcribiendo = false; break;
      case 'texto:escribiendo': c.escribioMs = ahoraMs; break;
      case 'mensaje:recibido': c.escribioMs = -Infinity; this._transitorio('UNDERSTANDING', ahoraMs, 0.5); break;
      case 'llm:inicio': c.generando = true; c.primerToken = false; a.turnoAbierto = true; a.yaSono = false; break;
      case 'llm:token': if (c.generando) c.primerToken = true; break;
      case 'llm:fin': c.generando = false; break;
      case 'llm:error': c.generando = false; break;
      case 'audio:inicio': if (this.estado === 'INTERRUPTED' || this.interrumpiendo) break; a.reproduciendo = true; a.yaSono = true; break; // audio rezagado de un turno cancelado
      case 'audio:fin': a.reproduciendo = false; a.finMs = ahoraMs; break;
      case 'turno:fin': a.turnoAbierto = false; a.reproduciendo = false; a.finMs = ahoraMs; break;
      case 'reaccion': if (['UNDERSTANDING', 'SMILING', 'SURPRISED', 'LISTENING_NOD'].includes(d.estado)) this._transitorio(d.estado, ahoraMs, d.intensidad ?? 0.4); break;
      case 'interrupcion':
        if (!c.generando && !a.turnoAbierto && !a.reproduciendo) break; // nada que interrumpir
        this.interrumpiendo = true; c.generando = false; Object.assign(a, { reproduciendo: false, turnoAbierto: false });
        this._transitorio('INTERRUPTED', ahoraMs, 1); break;
      case 'interrupcion:completa': this.interrumpiendo = false; break;
      case 'tick': break;
      default: throw new Error(`Evento desconocido: ${evento}`);
    }
    return this._derivar(evento, ahoraMs);
  }

  /** Recalcula con el reloj (vencimiento de transitorios). */
  tick(ahoraMs) { return this.aplicar('tick', {}, ahoraMs); }

  _transitorio(estado, ahoraMs, intensidad) {
    this.transitorio = { estado, hasta: ahoraMs + DEF_ESTADOS[estado].duracionMs, intensidad };
  }

  /** Prioridad fija: la misma combinación de hechos da siempre el mismo estado. */
  calcular(ahoraMs) {
    const a = this.audio, c = this.conv, tr = this.transitorio && this.transitorio.hasta > ahoraMs ? this.transitorio : null;
    if (this.tecnico !== 'LISTO') return 'IDLE';
    if (tr?.estado === 'INTERRUPTED' || this.interrumpiendo) return 'INTERRUPTED';
    if (a.reproduciendo) return 'SPEAKING';
    if (a.turnoAbierto && a.yaSono) return 'PAUSING';
    if (c.usuarioHablando) return tr?.estado === 'LISTENING_NOD' ? 'LISTENING_NOD' : 'LISTENING';
    if (c.transcribiendo) return 'ANALYZING';
    if (c.generando && tr?.estado === 'UNDERSTANDING') return 'UNDERSTANDING';
    if (c.generando || (a.turnoAbierto && !a.yaSono)) return 'THINKING';
    if (tr && (tr.estado === 'SMILING' || tr.estado === 'SURPRISED' || tr.estado === 'UNDERSTANDING')) return tr.estado;
    if (ahoraMs - c.escribioMs < ESCRITURA_MS) return 'READING';
    if (c.mic && ahoraMs - a.finMs < ESPERA_RESPUESTA_MS) return 'LISTENING';
    return 'IDLE';
  }

  _derivar(evento, ahoraMs) {
    const nuevo = this.calcular(ahoraMs);
    if (nuevo !== this.estado) {
      const de = this.estado;
      if (!TRANSICIONES[de].has(nuevo)) this.violaciones.push({ de, a: nuevo, evento, t: ahoraMs });
      this.estado = nuevo;
      const d = { de, a: nuevo, tecnico: this.tecnico, evento, t: ahoraMs, intensidad: this.transitorio?.estado === nuevo ? this.transitorio.intensidad : null };
      this.historial.push(d); if (this.historial.length > 500) this.historial.shift();
      this.onCambio?.(d);
    }
    return this.estado;
  }
}
