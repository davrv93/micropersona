// RetratoRenderer: anima un retrato fijo por DEFORMACIÓN GEOMÉTRICA (piecewise affine warp sobre una
// triangulación de Delaunay de landmarks de MediaPipe + anclas), en CPU, dentro de un worker que es dueño
// del lienzo visible (OffscreenCanvas). No es un modelo neuronal ni regenera el rostro: mueve la textura del
// retrato original por triángulos, compone el iris en la posición de la mirada y pinta la cavidad de la boca.
//
// Compatible con la interfaz KeyframeRenderer de MicroMotion: una pose entra → un fotograma sale.
//
//   const r = new RetratoRenderer({ canvas, size: 512 });
//   await r.cargar({ imagen: blobWebp, geometria: leerGeometria(buf) });
//   const id = r.render({ blinkL: 1, blinkR: 1, jawOpen: 0.4 });   // no bloquea; si está ocupado gana la última pose
//   r.stats  // {fps, renderMsP50, renderMsP95, dropped, frames, plegados}
//   r.liberar();
//
// Parámetros de pose (todos opcionales, 0 por defecto; convención en retargeting-retrato.js):
//   headYaw, headPitch, headRoll (grados; |·| ≤ 8 recomendado, se recorta a 10), headX, headY (fracción del
//   ancho de cara), breath 0..1, blinkL, blinkR, eyeWide 0..1, gazeX, gazeY −1..1, browInnerUp, browOuterUpL,
//   browOuterUpR, browDown, smile, jawOpen, mouthWide, mouthRound, lipsClosed, upperLipUp, lowerLipDown 0..1.
//
// Opciones extra (no forman parte de la interfaz KeyframeRenderer): metodo 'pixel' (por defecto) | 'canvas2d'
// (solo para comparar), modo 'worker' (por defecto) | 'principal' (mismo núcleo en el hilo principal: respaldo
// sin OffscreenCanvas transferible y medida con CPU limitada, que Chrome no aplica a los workers).

import { NucleoRetrato } from './render-nucleo.js';
export { POSE_NEUTRA } from './retargeting-retrato.js';

const VENTANA = 240;

export class RetratoRenderer {
  /**
   * @param {{canvas: HTMLCanvasElement, size?: number, metodo?: 'pixel'|'canvas2d', modo?: 'worker'|'principal'}} op
   */
  constructor({ canvas, size = 512, metodo = 'pixel', modo = 'worker' }) {
    this.size = size; this.modo = modo;
    canvas.width = size; canvas.height = size;
    this._id = 0; this._enVuelo = false; this._pendiente = null; this._listo = false; this._hecho = 0;
    this._frames = 0; this._dropped = 0; this._ms = []; this._tiempos = []; this._ultimo = null;
    this._esperas = []; this._resp = new Map(); this.info = null;
    if (modo === 'principal') {
      this._canvas = canvas;
      this._nucleo = new NucleoRetrato(canvas.getContext('2d', { alpha: false, willReadFrequently: true }), size, metodo);
      this._canal = new MessageChannel();
      this._canal.port1.onmessage = () => { const p = this._pendiente; this._pendiente = null; if (p) this._mensaje({ tipo: 'frame', id: p.id, ...this._nucleo.dibujar(p.pose) }); };
      return;
    }
    const off = canvas.transferControlToOffscreen();
    this._w = new Worker(new URL('../workers/render-worker.js', import.meta.url), { type: 'module' });
    this._w.onmessage = (e) => this._mensaje(e.data);
    this._w.onerror = (e) => { this.error = e.message || 'error en el worker de render'; for (const f of this._resp.values()) f.reject?.(new Error(this.error)); this._resp.clear(); };
    this._w.postMessage({ tipo: 'init', canvas: off, size, metodo }, [off]);
  }

  _mensaje(m) {
    if (m.tipo === 'frame') {
      this._enVuelo = false;
      if (!m.omitido) {
        this._frames++; this._ultimo = m;
        this._ms.push(m.ms); if (this._ms.length > VENTANA) this._ms.shift();
        const ahora = performance.now(); this._tiempos.push(ahora);
        while (this._tiempos.length && ahora - this._tiempos[0] > 1000) this._tiempos.shift();
      }
      this._hecho = m.id;
      this._esperas = this._esperas.filter(([id, res]) => (m.id >= id ? (res(m), false) : true));
      if (this._pendiente && this.modo !== 'principal') { const { id, pose } = this._pendiente; this._pendiente = null; this._enviar(id, pose); }
      return;
    }
    if (m.tipo === 'error') {
      this.error = m.mensaje; this._enVuelo = false;
      for (const r of this._resp.values()) r.reject(new Error(m.mensaje));
      this._resp.clear();
      console.error('render-worker:', m.mensaje);
      return;
    }
    const r = this._resp.get(m.tipo);
    if (r) { this._resp.delete(m.tipo); r.resolve(m); }
  }

  _pedir(tipo, msg, respuesta, transfer = []) {
    return new Promise((resolve, reject) => { this._resp.set(respuesta, { resolve, reject }); this._w.postMessage({ tipo, ...msg }, transfer); });
  }

  _enviar(id, pose) {
    this._enVuelo = true;
    if (this.modo === 'principal') { this._pendiente = { id, pose }; this._canal.port2.postMessage(0); return; }
    this._w.postMessage({ tipo: 'pose', id, pose });
  }

  /**
   * Carga el retrato y su geometría (construye malla, retargeting y lienzo; dibuja el fondo una vez).
   * @param {{imagen: Blob|ImageBitmap, geometria: {width:number,height:number,landmarks:Float32Array}}} op
   * @returns {Promise<Object>} info de la malla (vértices, triángulos, restricciones…)
   */
  async cargar({ imagen, geometria }) {
    const bmp = imagen instanceof ImageBitmap ? imagen : await createImageBitmap(imagen);
    const geo = { width: geometria.width, height: geometria.height, landmarks: Float32Array.from(geometria.landmarks) };
    if (this.modo === 'principal') this.info = this._nucleo.cargar(bmp, geo);
    else this.info = (await this._pedir('cargar', { imagen: bmp, geometria: geo }, 'cargado', [bmp, geo.landmarks.buffer])).info;
    this._listo = true;
    if (this._pendiente && !this._enVuelo) { const { id, pose } = this._pendiente; this._pendiente = null; this._enviar(id, pose); }
    return this.info;
  }

  /**
   * Pide un fotograma para la pose. No bloquea: si hay uno en curso, la pose queda pendiente y sustituye a la
   * pendiente anterior (que cuenta como descartada).
   * @param {Object} pose
   * @returns {number} id del fotograma
   */
  render(pose = {}) {
    const id = ++this._id;
    if (this._enVuelo || !this._listo) {
      if (this._pendiente) this._dropped++;
      this._pendiente = { id, pose };
      return id;
    }
    this._enviar(id, pose);
    return id;
  }

  /** Promesa que se cumple cuando se dibuja el fotograma `id` (o uno posterior que lo sustituyó). */
  esperar(id = this._id) {
    if (this._hecho >= id) return Promise.resolve(this._ultimo);
    return new Promise((res) => this._esperas.push([id, res]));
  }

  /** PNG del lienzo actual (para hojas de contacto y pruebas). */
  async capturar() {
    if (this.modo === 'principal') return new Promise((res) => this._canvas.toBlob(res, 'image/png'));
    return (await this._pedir('capturar', {}, 'captura')).blob;
  }

  /** Cambia el método de rasterizado ('pixel' | 'canvas2d'); redibuja el fondo. */
  async usarMetodo(metodo) { if (this.modo === 'principal') this._nucleo.usarMetodo(metodo); else await this._pedir('metodo', { metodo }, 'metodo-ok'); }

  /** Superpone la malla (depuración). */
  async verMalla(visible = true) { if (this.modo === 'principal') this._nucleo.verMalla(visible); else await this._pedir('malla', { visible }, 'malla-ok'); }

  /** @returns {{fps:number, renderMsP50:number, renderMsP95:number, dropped:number, frames:number, plegados:number}} */
  get stats() {
    const ms = [...this._ms].sort((a, b) => a - b);
    const q = (f) => (ms.length ? ms[Math.min(ms.length - 1, Math.floor(f * ms.length))] : 0);
    const ahora = performance.now();
    while (this._tiempos.length && ahora - this._tiempos[0] > 1000) this._tiempos.shift();
    return { fps: this._tiempos.length, renderMsP50: +q(0.5).toFixed(2), renderMsP95: +q(0.95).toFixed(2), dropped: this._dropped, frames: this._frames, plegados: this._ultimo?.plegados ?? 0 };
  }

  /** Termina el worker y libera la imagen, la malla y los búferes. */
  liberar() {
    this._w?.terminate(); this._w = null; this._nucleo?.liberar(); this._nucleo = null;
    this._canal?.port1.close(); this._listo = false; this._pendiente = null;
    for (const [, res] of this._esperas) res(null);
    this._esperas = [];
  }
}
