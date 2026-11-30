// Motor de voz de MicroPersona: Kokoro-82M v1.0 en un Web Worker (ONNX Runtime Web, CPU), con la duración REAL de
// cada fonema (variante ONNX «timestamped» de onnx-community: salida `durations`) → palabras y visemas.
// Misma interfaz que cualquier motor de voz de MicroPersona:
//   const tts = new KokoroEngine({ cuant: 'w4', voz: 'em_alex' });
//   await tts.load({ onProgress, signal });
//   const r = await tts.synthesize('Hola, ¿cómo estás?', { voice: 'em_alex', speed: 1, signal });
//   // r = { pcm, sampleRate, phonemes:[{p,start,end}], words:[{w,start,end}], visemes:[{v,start,end}], timing:'durations', text, stats }
//   await tts.prewarm(['Entiendo.']); tts.getCached('Entiendo.'); tts.dispose();
// Pesos Kokoro-82M: Apache-2.0 (hexgrad/Kokoro-82M; ONNX de onnx-community). W4 = cuantización solo de pesos
// (int4 por bloques) hecha con herramientas/cuantizar_pesos.py (de mv-voz, MIT) sobre el grafo «timestamped».

const REPO = 'Kokoro-82M-v1.0-ONNX-timestamped';
export const KOKORO = Object.freeze({
  repo: `onnx-community/${REPO}`,
  revision: 'dd4401a9add81ac692d20e240d22ec9dda82cc29',
  licencia: 'Apache-2.0 (pesos Kokoro-82M de hexgrad; conversión ONNX de onnx-community)',
  /** Espejo local (servir.mjs → trabajo/modelos/). La W4 no está en Hugging Face: se aloja en el espejo propio. */
  baseLocal: `/micropersona/modelos/tts/${REPO}/`,
  baseRemota: `https://huggingface.co/onnx-community/${REPO}/resolve/dd4401a9add81ac692d20e240d22ec9dda82cc29/`,
  variantes: {
    w4: { archivo: 'onnx/model_w4.onnx', bytes: 44763972, sha256: '3989a649ebaa23fbf3cbfe481914f4d4aa6cc4a2d5d9fdbe2795dfc25d9a6550', soloEspejo: true },
    q8: { archivo: 'onnx/model_quantized.onnx', bytes: 92361055, sha256: 'c0c02b3299fd97c34ea92a98e6d41eaa1a739c8f77bf685aac34bd7b34c1132c' },
  },
  voces: {
    em_alex: { nombre: 'Alex (masculina)', sha256: '27809e9eafdcbcfff90a3016c697568676531de2a2c39cee29c96c7bd6b83e95' },
    em_santa: { nombre: 'Santa (masculina)', sha256: 'ad43b774e1ca24d05c6161297d8aeb770ac3d29bb95daf516727af5f7d543683' },
    ef_dora: { nombre: 'Dora (femenina)', sha256: 'f66ec66bd295acb18372e37008533a9a3228483ccd294e7538d5d9294ac9a532', nota: 'leyó «Mueve» como «Nueve» en las muestras del frente V' },
  },
});

const ORT_BASE = new URL('../../vendor/ort/', import.meta.url).href;
const WORKER_URL = new URL('../../workers/tts-kokoro.worker.js', import.meta.url);
const clave = (t) => String(t ?? '').trim().replace(/\s+/g, ' ');
const abortError = () => { try { return new DOMException('Operación cancelada.', 'AbortError'); } catch { const e = new Error('Operación cancelada.'); e.name = 'AbortError'; return e; } };
const clonar = (r) => ({ ...r, pcm: r.pcm.slice(), phonemes: r.phonemes.map((x) => ({ ...x })), words: r.words.map((x) => ({ ...x })), visemes: r.visemes.map((x) => ({ ...x })), stats: { ...r.stats } });

export class KokoroEngine {
  /** @param {{cuant?:'w4'|'q8', voz?:string, base?:string, threads?:number, idleMs?:number}} [o] */
  constructor({ cuant = 'w4', voz = 'em_alex', base, threads = 2, idleMs = 30 * 60 * 1000 } = {}) {
    if (!KOKORO.variantes[cuant]) throw new Error(`Variante de Kokoro desconocida: ${cuant}`);
    if (!KOKORO.voces[voz]) throw new Error(`Voz de Kokoro desconocida: ${voz}`);
    this.cuant = cuant; this.voz = voz; this.base = base || KOKORO.baseLocal; this.threads = threads; this.idleMs = idleMs;
    this._w = null; this._carga = null; this._seq = 0; this._pend = new Map(); this._cola = Promise.resolve();
    this._cache = new Map(); this.info = null;
  }

  get loaded() { return !!(this._w && this.info && !this._carga); }
  get cacheBytes() { let b = 0; for (const r of this._cache.values()) b += r.pcm.byteLength; return b; }

  async load({ onProgress, signal } = {}) {
    if (this.loaded) return this.info;
    if (this._carga) return this._carga;
    this._carga = new Promise((res, rej) => {
      const w = new Worker(WORKER_URL, { type: 'module', name: 'mp-tts-kokoro' });
      this._w = w;
      const abortar = () => { w.terminate(); this._w = null; rej(abortError()); };
      signal?.addEventListener('abort', abortar, { once: true });
      w.onmessage = (e) => {
        const d = e.data;
        if (d.tipo === 'progreso') onProgress?.({ fase: d.fase, loaded: d.loaded, total: d.total, fromCache: d.fromCache });
        else if (d.tipo === 'listo') { signal?.removeEventListener('abort', abortar); this.info = d.info; w.onmessage = (ev) => this._mensaje(ev.data); res(d.info); }
        else if (d.tipo === 'error') { signal?.removeEventListener('abort', abortar); w.terminate(); this._w = null; rej(new Error(d.mensaje)); }
      };
      w.onerror = (e) => { w.terminate(); this._w = null; rej(new Error(e.message || 'No se pudo iniciar la voz.')); };
      w.postMessage({ tipo: 'cargar', base: new URL(this.base, location.href).href, ortBase: ORT_BASE, cuant: this.cuant, voz: this.voz, hilos: this.threads });
    }).finally(() => { this._carga = null; });
    const info = await this._carga;
    this._programarReposo();
    return info;
  }

  _mensaje(d) {
    const p = this._pend.get(d.id);
    if (!p) return;
    this._pend.delete(d.id);
    if (d.tipo === 'error') p.rej(new Error(d.mensaje));
    else p.res({ pcm: d.pcm, sampleRate: d.sampleRate, phonemes: d.phonemes, words: d.words, visemes: d.visemes, timing: 'durations', text: d.text, ipa: d.ipa, stats: d.stats });
  }

  _programarReposo() { clearTimeout(this._tReposo); this._tReposo = setTimeout(() => this.dispose(), this.idleMs); }

  /** Sintetiza una frase. Las síntesis van en cola (un worker, una inferencia a la vez). */
  async synthesize(texto, { voice, speed = 1, signal } = {}) {
    if (voice && voice !== this.voz) throw new Error(`Este motor cargó la voz ${this.voz}; para usar ${voice}, crea otro.`);
    if (signal?.aborted) throw abortError();
    if (!this.loaded) await this.load({ signal });
    const id = ++this._seq;
    const tarea = this._cola.then(() => {
      if (signal?.aborted) throw abortError();
      return new Promise((res, rej) => { this._pend.set(id, { res, rej }); this._w.postMessage({ tipo: 'sintetizar', id, texto: String(texto), voz: this.voz, speed }); });
    });
    this._cola = tarea.catch(() => {});
    const r = await tarea;
    this._programarReposo();
    if (signal?.aborted) throw abortError(); // la inferencia no se puede cortar: se descarta el resultado
    return r;
  }

  /** Muletillas por personaje: se sintetizan una vez y quedan en memoria. */
  async prewarm(frases, { speed = 1, signal } = {}) {
    const t0 = performance.now(); let n = 0;
    for (const f of frases) {
      if (signal?.aborted) break;
      if (this._cache.has(clave(f))) continue;
      this._cache.set(clave(f), await this.synthesize(f, { speed, signal })); n++;
    }
    return { frases: n, ms: Math.round(performance.now() - t0), bytes: this.cacheBytes };
  }

  getCached(texto) { const r = this._cache.get(clave(texto)); return r ? { ...clonar(r), stats: { ...r.stats, fromCache: true } } : null; }

  dispose() {
    clearTimeout(this._tReposo);
    for (const p of this._pend.values()) p.rej(abortError());
    this._pend.clear();
    this._w?.terminate(); this._w = null; this.info = null;
  }
}
