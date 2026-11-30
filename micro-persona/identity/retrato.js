// Generador de retratos sintéticos (MobileStyleGAN FFHQ v2, ONNX Runtime Web en CPU/WASM) para crear
// la apariencia de un personaje. Corre en un worker de módulo (workers/retrato-worker.js).
//
//   const r = await generarRetrato({ seed: 2010821594, psi: 0.7, size: 512, onProgress });
//   // r.blob (image/webp), r.seed, r.psi, r.latent (W truncado, Float32Array), r.dims, r.ms
//   liberarGenerador();   // SIEMPRE al terminar de crear el personaje: libera ~93 MB de modelo y su memoria
//
// Solo en la creación del personaje: el modelo de síntesis (93 MB) excede el presupuesto de descarga de
// ~50 MB y su sesión ocupa cientos de MB. En la entrevista el rostro NO se regenera: se anima por
// deformación geométrica (animation/render-retrato.js).
// Rostros sintéticos (generador entrenado en FFHQ): no corresponden a personas reales y se etiquetan como artificiales.

export const MODELOS_RETRATO = {
  map: '/microimage/a/mobilestylegan_ffhq_v2-map.onnx',   // 8,4 MB
  synth: '/microimage/a/mobilestylegan_ffhq_v2-synth.onnx', // 93 MB
};

let worker = null, secuencia = 0;
const pendientes = new Map();

function obtenerWorker() {
  if (worker) return worker;
  worker = new Worker(new URL('../workers/retrato-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (e) => {
    const m = e.data, p = pendientes.get(m.id);
    if (!p) return;
    if (m.tipo === 'progreso') p.onProgress?.(m);
    else if (m.tipo === 'listo') { pendientes.delete(m.id); p.resolve(m); }
    else if (m.tipo === 'error') { pendientes.delete(m.id); p.reject(m.nombre === 'AbortError' ? new DOMException('Cancelado', 'AbortError') : new Error(m.mensaje)); }
  };
  worker.onerror = (e) => { for (const p of pendientes.values()) p.reject(new Error('Worker del generador: ' + (e.message || 'error'))); pendientes.clear(); liberarGenerador(); };
  return worker;
}

/**
 * Genera un retrato sintético.
 * @param {Object} op
 * @param {number} op.seed  semilla uint32 (misma semántica que MicroImage v9)
 * @param {number} [op.psi=0.7]  truncamiento hacia la media de W
 * @param {number} [op.size=512]  lado de la imagen de salida (la red produce 1024²; se reduce con filtro de caja)
 * @param {(p:{fase:string, recibidos?:number, total?:number, deCache?:boolean})=>void} [op.onProgress]  bytes reales de descarga
 * @param {AbortSignal} [op.signal]
 * @param {number} [op.hilos]  hilos WASM (por defecto la mitad de los núcleos, máx. 4)
 * @param {boolean} [op.cache=true]  guardar/leer los ONNX en Cache Storage
 * @param {boolean} [op.arena=false]  arena de memoria de ONNX Runtime (más rápida en lotes, mucha más RAM)
 * @param {'all'|'extended'|'basic'|'disabled'} [op.optimizacion='all']  nivel de optimización del grafo
 * @returns {Promise<{blob: Blob, seed: number, psi: number, latent: Float32Array, dims: number[], ms: Object, hilos: number}>}
 */
export function generarRetrato({ seed, psi = 0.7, size = 512, onProgress, signal, hilos, cache = true, arena = false, optimizacion = 'all', prepacking = true, modelos = MODELOS_RETRATO } = {}) {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) return Promise.reject(new Error('Semilla inválida (uint32)'));
  if (!(psi > 0 && psi <= 1.5)) return Promise.reject(new Error('psi fuera de rango'));
  const w = obtenerWorker(), id = ++secuencia;
  const abs = { map: new URL(modelos.map, location.href).href, synth: new URL(modelos.synth, location.href).href };
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Cancelado', 'AbortError'));
    pendientes.set(id, { resolve: (m) => resolve({ blob: m.blob, seed: m.seed, psi: m.psi, latent: m.latent, dims: m.dims, ms: m.ms, hilos: m.hilos }), reject, onProgress });
    signal?.addEventListener('abort', () => { w.postMessage({ tipo: 'cancelar', id }); }, { once: true });
    w.postMessage({ tipo: 'generar', id, seed, psi, size, modelos: abs, hilos, cache, arena, optimizacion, prepacking });
  });
}

/** Termina el worker del generador: libera las sesiones ONNX y toda su memoria WASM. */
export function liberarGenerador() {
  if (!worker) return;
  worker.terminate(); worker = null;
  for (const p of pendientes.values()) p.reject(new DOMException('Generador liberado', 'AbortError'));
  pendientes.clear();
}

const MAGIA_LAT = 0x544c504d; // 'MPLT'

/**
 * latent.bin: cabecera ('MPLT', versión u16=1, nDims u16, semilla u32, psi f32, dims u32[nDims]) + W f32[]. Little-endian.
 * @param {{latent: Float32Array, dims: number[], seed: number, psi: number}} r
 * @returns {ArrayBuffer}
 */
export function serializarLatente({ latent, dims, seed, psi }) {
  const cab = 16 + dims.length * 4, buf = new ArrayBuffer(cab + latent.length * 4), dv = new DataView(buf);
  dv.setUint32(0, MAGIA_LAT, true); dv.setUint16(4, 1, true); dv.setUint16(6, dims.length, true);
  dv.setUint32(8, seed >>> 0, true); dv.setFloat32(12, psi, true);
  dims.forEach((d, i) => dv.setUint32(16 + i * 4, d, true));
  for (let i = 0; i < latent.length; i++) dv.setFloat32(cab + i * 4, latent[i], true);
  return buf;
}

/** @returns {{latent: Float32Array, dims: number[], seed: number, psi: number}} */
export function leerLatente(buf) {
  const ab = buf instanceof ArrayBuffer ? buf : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const dv = new DataView(ab);
  if (dv.getUint32(0, true) !== MAGIA_LAT || dv.getUint16(4, true) !== 1) throw new Error('latent.bin no reconocido');
  const nd = dv.getUint16(6, true), seed = dv.getUint32(8, true), psi = dv.getFloat32(12, true);
  const dims = Array.from({ length: nd }, (_, i) => dv.getUint32(16 + i * 4, true));
  const n = dims.reduce((a, b) => a * b, 1), cab = 16 + nd * 4;
  if (ab.byteLength !== cab + n * 4) throw new Error('latent.bin: tamaño incoherente');
  const latent = new Float32Array(n);
  for (let i = 0; i < n; i++) latent[i] = dv.getFloat32(cab + i * 4, true);
  return { latent, dims, seed, psi };
}
