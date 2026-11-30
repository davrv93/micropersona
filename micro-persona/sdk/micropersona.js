// SDK de MicroPersona (§27).
//   import { MicroPersona } from '/micropersona/sdk/micropersona.js';
//   const mp = await MicroPersona.create({ backend: 'wasm', device: 'cpu', language: 'es' });
//   mp.on('state:changed', (d) => …);  mp.on('response:token', …);  mp.on('speech:start', …);
//   await mp.loadCharacter('persona-001');          // integrado, un .persona (File/Blob/ArrayBuffer) o {identidad, retrato, geometria}
//   await mp.mount(document.querySelector('canvas'));
//   await mp.prepare();                              // descargas y carga en secuencia, progreso real en 'progress'
//   await mp.startInterview({ mode: 'profesional', topic: 'IA', input: ['text', 'microphone'], streaming: true });
//   await mp.send('¿Cómo empezaste en la programación?');
//   mp.interrupt();  await mp.end();  await mp.dispose();
// Eventos: state:changed, transcript:partial, transcript:final, response:token, response:sentence, subtitle,
// speech:start, speech:end, interrupted, barge-in, reaction, provider:changed, notice, progress, ready,
// turn:metrics, microphone:state, microphone:level, error.
import { Orquestador } from '../core/persona-orchestrator.js';
import { leerGeometria } from '../animation/geometria.js';
import { exportarPersona, importarPersona } from '../identity/paquete.js';
import { crearIdentidad, validarIdentidad, nombreCompleto, MODOS_ENTREVISTA, VOCES } from '../identity/identidad.js';
import { leer, guardar, borrar, claves } from '../persistence/idb.js';
import { PRESETS } from '../conversation/providers/externos.js';
import { evaluarConRubrica } from '../conversation/evaluacion.js';

const BASE = new URL('../', import.meta.url).href;
export const PERSONAJES_INTEGRADOS = Object.freeze(['persona-001', 'persona-002', 'persona-003']);
export { MODOS_ENTREVISTA, VOCES, PRESETS, nombreCompleto };

async function bytes(url) { const r = await fetch(url); if (!r.ok) throw new Error(`No se pudo leer ${url} (HTTP ${r.status})`); return new Uint8Array(await r.arrayBuffer()); }

export class MicroPersonaInstancia {
  constructor(opciones) {
    this.opciones = opciones;
    this.o = new Orquestador(opciones);
    this.personaje = null;
  }

  on(evento, fn) { return this.o.bus.on(evento, fn); }
  off(evento, fn) { this.o.bus.off(evento, fn); }

  get state() { return this.o.estado; }
  get indicator() { return this.o.indicador; }
  get provider() { return this.o.resolver.etiqueta; }
  get resources() { return this.o.recursos.estado; }

  /** Personajes disponibles: los integrados y los guardados en este equipo. */
  async listCharacters() {
    const guardados = (await claves('personas')).filter((id) => !PERSONAJES_INTEGRADOS.includes(id));
    const lista = [];
    for (const id of PERSONAJES_INTEGRADOS) {
      try { const i = JSON.parse(new TextDecoder().decode(await bytes(`${BASE}personajes/${id}/identity.json`))); lista.push({ id, nombre: nombreCompleto(i), profesion: i.profession, edad: i.age, integrado: true, retratoUrl: `${BASE}personajes/${id}/portrait.webp`, modo: i.interview?.mode }); } catch {}
    }
    for (const id of guardados) {
      const p = await leer('personas', id);
      if (p) lista.push({ id, nombre: nombreCompleto(p.identidad), profesion: p.identidad.profession, edad: p.identidad.age, integrado: false, retrato: p.retrato, modo: p.identidad.interview?.mode });
    }
    return lista;
  }

  /**
   * Carga un personaje.
   * @param {string|Blob|ArrayBuffer|Uint8Array|{identidad:object, retrato:Blob, geometria:ArrayBuffer|object}} fuente
   */
  async loadCharacter(fuente) {
    let identidad, retrato, geometriaBuf, latente = null, conocimiento = [], tablaBoca;
    if (typeof fuente === 'string') {
      const guardado = await leer('personas', fuente);
      if (guardado) ({ identidad, retrato, geometria: geometriaBuf, latente, conocimiento = [] } = guardado);
      else if (PERSONAJES_INTEGRADOS.includes(fuente)) {
        const dir = `${BASE}personajes/${fuente}/`;
        identidad = JSON.parse(new TextDecoder().decode(await bytes(dir + 'identity.json')));
        retrato = new Blob([await bytes(dir + 'portrait.webp')], { type: 'image/webp' });
        geometriaBuf = (await bytes(dir + 'geometry.bin')).buffer;
        try { latente = (await bytes(dir + 'latent.bin')).buffer; } catch {}
      } else throw new Error(`No existe el personaje «${fuente}».`);
    } else if (fuente instanceof Blob || fuente instanceof ArrayBuffer || fuente instanceof Uint8Array) {
      const buf = fuente instanceof Blob ? new Uint8Array(await fuente.arrayBuffer()) : new Uint8Array(fuente);
      const p = await importarPersona(buf);
      ({ identidad, latente, conocimiento, visemas: tablaBoca } = p);
      retrato = new Blob([p.retrato], { type: 'image/webp' }); geometriaBuf = p.geometria;
      if (p.avisos.length) this.o.bus.emit('notice', { tipo: 'identidad', mensaje: p.avisos.join(' ') });
    } else {
      ({ identidad, retrato, latente = null, conocimiento = [] } = fuente);
      geometriaBuf = fuente.geometria instanceof ArrayBuffer ? fuente.geometria : null;
      if (!geometriaBuf && fuente.geometria) this._geo = fuente.geometria;
    }
    const v = validarIdentidad(identidad);
    if (!v.ok) throw new Error(`Identidad no válida: ${v.errores.join('; ')}`);
    const geometria = geometriaBuf ? leerGeometria(geometriaBuf) : this._geo;
    this.personaje = { identidad, retrato, geometriaBuf, latente, conocimiento };
    await this.o.cargarPersonaje({ identidad, retrato, geometria, tablaBoca });
    return identidad;
  }

  /** Guarda el personaje actual en este equipo (IndexedDB). */
  async saveCharacter() {
    const p = this.personaje; if (!p) throw new Error('No hay personaje cargado.');
    await guardar('personas', p.identidad.id, { identidad: p.identidad, retrato: p.retrato, geometria: p.geometriaBuf, latente: p.latente, conocimiento: p.conocimiento });
  }

  async deleteCharacter(id) { if (PERSONAJES_INTEGRADOS.includes(id)) throw new Error('Los personajes integrados no se borran.'); await borrar('personas', id); }

  /** Exporta el personaje actual como archivo .persona. */
  async exportCharacter() {
    const p = this.personaje; if (!p) throw new Error('No hay personaje cargado.');
    const b = await exportarPersona({ identidad: p.identidad, retrato: new Uint8Array(await p.retrato.arrayBuffer()), geometria: p.geometriaBuf, latente: p.latente, conocimiento: p.conocimiento });
    return new Blob([b], { type: 'application/zip' });
  }

  /**
   * Genera un retrato sintético (MobileStyleGAN con semilla) y su geometría (MediaPipe). El generador y el
   * detector se descargan solo aquí y se liberan al terminar (el generador pesa ~100 MB: no cabe junto al resto).
   * @returns {Promise<{retrato:Blob, geometria:ArrayBuffer, latente:ArrayBuffer, seed:number, psi:number}>}
   */
  async generatePortrait({ seed, psi = 0.7, onProgress, signal } = {}) {
    const { generarRetrato, liberarGenerador, serializarLatente } = await import('../identity/retrato.js');
    const { extraerGeometria, serializarGeometria } = await import('../animation/geometria.js');
    const s = seed ?? crypto.getRandomValues(new Uint32Array(1))[0];
    let r;
    try { r = await generarRetrato({ seed: s, psi, size: 512, onProgress, signal }); } finally { liberarGenerador(); }
    const g = await extraerGeometria(r.blob, { onProgress, signal });
    return { retrato: r.blob, geometria: serializarGeometria(g), latente: serializarLatente({ latent: r.latent, dims: r.dims, seed: s, psi }), seed: s, psi };
  }

  /** Crea, carga y guarda un personaje con un retrato de generatePortrait(). */
  async createCharacter(campos, retrato) {
    const identidad = crearIdentidad({ ...campos, appearance: { model: 'MobileStyleGAN', seed: retrato.seed, psi: retrato.psi, latent: 'latent.bin' } });
    await this.loadCharacter({ identidad, retrato: retrato.retrato, geometria: retrato.geometria, latente: retrato.latente });
    await this.saveCharacter();
    return identidad;
  }

  /** Desbloquea el audio: llamar en el manejador de un clic antes de preparar o empezar. */
  unlockAudio() { return this.o.desbloquearAudio(); }

  async mount(canvas, o) { await this.o.montar(canvas, o); }
  async prepare({ signal } = {}) { await this.o.preparar({ signal }); }

  async startInterview({ mode, topic, role, difficulty, input = ['text'], streaming = true, greeting = true } = {}) {
    if (!streaming) throw new Error('Solo se admite streaming.');
    await this.o.iniciarEntrevista({ modo: mode, tema: topic, rol: role, dificultad: difficulty, entrada: input, saludo: greeting });
  }

  send(text) { return this.o.enviar(text); }
  typing() { this.o.escribiendo(); }
  startMicrophone() { return this.o.activarMicrofono(); }
  stopMicrophone() { this.o.desactivarMicrofono(); }
  pushToTalk(active) { this.o.pulsarParaHablar(active); }
  halfDuplex(active) { this.o.semiduplex(active); }
  interrupt() { return this.o.interrumpir('boton'); }
  set volume(v) { this.o.volumen = v; }
  get volume() { return this.o.volumen; }

  /** Cambia el contexto de la entrevista (modo, tema, rol, dificultad) sin perder el historial. */
  setContext({ mode, topic, role, difficulty } = {}) {
    if (!this.o.entrevista) throw new Error('No hay entrevista en curso.');
    Object.assign(this.o.entrevista, { ...(mode && { modo: mode }), ...(topic != null && { tema: topic }), ...(role && { rol: role }), ...(difficulty && { dificultad: difficulty }) });
  }

  history() { return this.o.memoria?.turnos.map((t) => ({ ...t })) || []; }
  exportInterview() { return this.o.memoria?.exportar({ nombrePersonaje: nombreCompleto(this.personaje.identidad) }) || ''; }
  async clearHistory() { await this.o.memoria?.borrar(); }

  /** Evaluación con la rúbrica explícita del personaje (solo con el texto de la entrevista). */
  async evaluate({ signal } = {}) {
    const rub = this.personaje?.identidad.interview?.rubric;
    if (!rub) throw new Error('Este personaje no tiene rúbrica.');
    return evaluarConRubrica({ rubrica: rub, turnos: this.history(), resolver: this.o.resolver, tema: this.o.entrevista?.tema, signal });
  }

  metrics() { return this.o.medidas(); }

  // IA externa opcional (la clave vive solo en IndexedDB de este equipo)
  externalAI() { return this.o.resolver.leerConfig(); }
  async configureExternalAI(cfg) { await this.o.resolver.guardarConfig(cfg); return this.o.resolver.resolver(); }
  testExternalAI(cfg) { return this.o.resolver.probar(cfg); }
  async forgetExternalAI() { await this.o.resolver.borrarConfig(); return this.o.resolver.resolver(); }

  end() { return this.o.finalizar(); }
  dispose() { return this.o.liberar(); }
}

export const MicroPersona = Object.freeze({
  /** @param {{backend?:'wasm', device?:'cpu', language?:'es'} & ConstructorParameters<typeof Orquestador>[0]} o */
  async create({ backend = 'wasm', device = 'cpu', language = 'es', ...opciones } = {}) {
    if (backend !== 'wasm' || device !== 'cpu') throw new Error('MicroPersona corre en CPU con WebAssembly (backend "wasm", device "cpu").');
    if (language !== 'es') throw new Error('Por ahora solo español ("es").');
    if (typeof WebAssembly !== 'object') throw new Error('Este navegador no tiene WebAssembly.');
    return new MicroPersonaInstancia(opciones);
  },
});
