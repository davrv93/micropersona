// Worker de módulo: genera un retrato sintético con MobileStyleGAN (FFHQ v2, ONNX) en CPU/WASM.
// Mismo procedimiento que MicroImage v9 (src/index.html): latente z de la semilla con su rng/Box-Muller,
// mapping z→W, truncamiento w = media + psi·(w − media) con la media de 32 W, síntesis W→img [1,3,1024,1024].
//
// Presupuesto: el modelo de síntesis pesa 93 MB (por encima del presupuesto de ~50 MB del proyecto). Por eso
// solo se usa al CREAR un personaje y se libera justo después (liberarGenerador() termina este worker).
// Nunca se usa por fotograma.
//
// Entrada: {tipo:'generar', id, seed, psi, size, modelos:{map, synth}, hilos, cache}
// Salidas: {tipo:'progreso', id, fase, recibidos, total, deCache} … {tipo:'listo', id, ...} | {tipo:'error', id, mensaje}
import * as ort from '../vendor/ort/ort.wasm.min.mjs';

const CACHE = 'micropersona-modelos-v1';
let mapping = null, synthesis = null, media = null, mediaDims = null, hilosActuales = 0;
let abortado = new Set();

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function latenteZ(seed) { const r = rng(seed), v = new Float32Array(512); for (let i = 0; i < 512; i += 2) { const a = Math.sqrt(-2 * Math.log(Math.max(r(), 1e-12))), b = 2 * Math.PI * r(); v[i] = a * Math.cos(b); v[i + 1] = a * Math.sin(b); } return v; }

async function bytesModelo(url, fase, id, usarCache) {
  let cache = null;
  if (usarCache && self.caches) {
    try {
      cache = await caches.open(CACHE);
      const hit = await cache.match(url);
      if (hit) { const b = new Uint8Array(await hit.arrayBuffer()); self.postMessage({ tipo: 'progreso', id, fase, recibidos: b.length, total: b.length, deCache: true }); return b; }
    } catch { cache = null; }
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status + ' en ' + url);
  const total = Number(res.headers.get('content-length')) || 0;
  const lector = res.body.getReader(), trozos = [];
  let recibidos = 0, ultimo = 0;
  for (;;) {
    if (abortado.has(id)) { await lector.cancel().catch(() => {}); throw new DOMException('Cancelado', 'AbortError'); }
    const { done, value } = await lector.read();
    if (done) break;
    trozos.push(value); recibidos += value.byteLength;
    const ahora = performance.now();
    if (ahora - ultimo > 100) { ultimo = ahora; self.postMessage({ tipo: 'progreso', id, fase, recibidos, total }); }
  }
  const b = new Uint8Array(recibidos); let o = 0;
  for (const t of trozos) { b.set(t, o); o += t.byteLength; }
  trozos.length = 0;
  self.postMessage({ tipo: 'progreso', id, fase, recibidos, total: total || recibidos });
  if (cache) { try { await cache.put(url, new Response(b, { headers: { 'content-type': 'application/octet-stream', 'content-length': String(b.length) } })); } catch { /* sin espacio: se ignora */ } }
  return b;
}

async function mapW(seed) {
  const input = new ort.Tensor('float32', latenteZ(seed), [1, 512]);
  const out = await mapping.run({ var: input });
  const w = out.style;
  const r = { data: Float32Array.from(w.data), dims: Array.from(w.dims) };
  input.dispose?.(); for (const t of Object.values(out)) t.dispose?.();
  return r;
}

async function preparar(m) {
  const hilos = m.hilos || Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) >> 1));
  if (hilosActuales && hilos !== hilosActuales && (mapping || synthesis)) { await liberarSesiones(); }
  ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
  ort.env.wasm.numThreads = self.crossOriginIsolated ? hilos : 1;
  ort.env.wasm.proxy = false;
  hilosActuales = hilos;
  // Memoria: sin arena ni patrón de memoria de ORT, el pico de RAM de la síntesis baja mucho (ver render-generador.json)
  const opts = { executionProviders: ['wasm'], graphOptimizationLevel: m.optimizacion || 'all', enableCpuMemArena: !!m.arena, enableMemPattern: !!m.arena };
  if (m.prepacking === false) opts.extra = { session: { disable_prepacking: '1' } };
  if (!mapping) {
    let b = await bytesModelo(m.modelos.map, 'modelo-mapping', m.id, m.cache !== false);
    self.postMessage({ tipo: 'progreso', id: m.id, fase: 'inicializando-mapping' });
    mapping = await ort.InferenceSession.create(b, opts); b = null;
    if (!mapping.inputNames.includes('var') || !mapping.outputNames.includes('style')) throw new Error('El ONNX de mapping no tiene la interfaz esperada (var → style)');
  }
  if (!media) {
    let acc = null;
    for (let i = 0; i < 32; i++) {
      if (abortado.has(m.id)) throw new DOMException('Cancelado', 'AbortError');
      const w = await mapW((0x32f19a + i * 2654435761) >>> 0);
      if (!acc) { acc = new Float64Array(w.data.length); mediaDims = w.dims; }
      for (let k = 0; k < acc.length; k++) acc[k] += w.data[k] / 32;
      self.postMessage({ tipo: 'progreso', id: m.id, fase: 'media-w', recibidos: i + 1, total: 32 });
    }
    media = Float32Array.from(acc);
  }
  if (!synthesis) {
    let b = await bytesModelo(m.modelos.synth, 'modelo-sintesis', m.id, m.cache !== false);
    self.postMessage({ tipo: 'progreso', id: m.id, fase: 'inicializando-sintesis' });
    synthesis = await ort.InferenceSession.create(b, opts); b = null;
    if (!synthesis.inputNames.includes('style') || !synthesis.outputNames.includes('img')) throw new Error('El ONNX de síntesis no tiene la interfaz esperada (style → img)');
  }
}

async function liberarSesiones() {
  for (const s of [mapping, synthesis]) if (s) { try { await s.release(); } catch { /* ya liberada */ } }
  mapping = synthesis = null; media = null; mediaDims = null;
}

/** Reduce RGBA 1024² a size² con filtro de caja (factor entero) o, si no, con OffscreenCanvas de alta calidad. */
function reducir(rgba, n, size) {
  const f = n / size;
  if (Number.isInteger(f)) {
    const out = new Uint8ClampedArray(size * size * 4), k = f * f;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0;
      for (let dy = 0; dy < f; dy++) { let o = ((y * f + dy) * n + x * f) * 4; for (let dx = 0; dx < f; dx++, o += 4) { r += rgba[o]; g += rgba[o + 1]; b += rgba[o + 2]; } }
      const q = (y * size + x) * 4; out[q] = r / k; out[q + 1] = g / k; out[q + 2] = b / k; out[q + 3] = 255;
    }
    return new ImageData(out, size, size);
  }
  const src = new OffscreenCanvas(n, n); src.getContext('2d').putImageData(new ImageData(rgba, n, n), 0, 0);
  const dst = new OffscreenCanvas(size, size), c = dst.getContext('2d');
  c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high'; c.drawImage(src, 0, 0, size, size);
  return c.getImageData(0, 0, size, size);
}

async function generar(m) {
  const t0 = performance.now();
  await preparar(m);
  const t1 = performance.now();
  const w = await mapW(m.seed >>> 0);
  const psi = m.psi;
  if (psi !== 1) {
    if (w.data.length !== media.length) throw new Error('Dimensiones de W incompatibles con la media');
    for (let i = 0; i < w.data.length; i++) w.data[i] = media[i] + psi * (w.data[i] - media[i]);
  }
  if (abortado.has(m.id)) throw new DOMException('Cancelado', 'AbortError');
  self.postMessage({ tipo: 'progreso', id: m.id, fase: 'sintesis' });
  const t2 = performance.now();
  const input = new ort.Tensor('float32', w.data, w.dims);
  const out = await synthesis.run({ style: input });
  const im = out.img, [, c, h, wd] = im.dims;
  if (c !== 3 || h !== wd) throw new Error('Salida inesperada de síntesis: ' + im.dims);
  const d = im.data, n = h * wd, rgba = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) { rgba[i * 4] = (d[i] + 1) * 127.5; rgba[i * 4 + 1] = (d[n + i] + 1) * 127.5; rgba[i * 4 + 2] = (d[2 * n + i] + 1) * 127.5; rgba[i * 4 + 3] = 255; }
  input.dispose?.(); for (const t of Object.values(out)) t.dispose?.();
  const t3 = performance.now();
  const img = reducir(rgba, h, m.size);
  const lienzo = new OffscreenCanvas(m.size, m.size);
  lienzo.getContext('2d').putImageData(img, 0, 0);
  const blob = await lienzo.convertToBlob({ type: 'image/webp', quality: 0.95 });
  return { blob, seed: m.seed >>> 0, psi, latent: w.data, dims: w.dims, ms: { preparacion: Math.round(t1 - t0), mapping: Math.round(t2 - t1), sintesis: Math.round(t3 - t2), total: Math.round(performance.now() - t0) }, hilos: ort.env.wasm.numThreads };
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.tipo === 'cancelar') { abortado.add(m.id); return; }
  if (m.tipo === 'liberar') { await liberarSesiones(); self.postMessage({ tipo: 'liberado' }); return; }
  if (m.tipo !== 'generar') return;
  try {
    const r = await generar(m);
    self.postMessage({ tipo: 'listo', id: m.id, ...r }, [r.latent.buffer]);
  } catch (err) {
    self.postMessage({ tipo: 'error', id: m.id, mensaje: String(err?.message || err), nombre: err?.name });
  } finally { abortado.delete(m.id); }
};
