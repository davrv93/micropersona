// Worker de voz: Kokoro-82M v1.0 (variante ONNX «timestamped», que devuelve la duración de cada fonema) con
// ONNX Runtime Web en CPU. Fonemas con g2p-es (MIT, propio), sin espeak-ng ni phonemizer (GPL).
// Motor y fonemas copiados de la rama mv-voz (commit eab2ab8, MicroVoice, MIT): speech/tts/kokoro/*.
//
// Entra:  {tipo:'cargar', base, ortBase, cuant:'w4'|'q8', voz, hilos}
//         {tipo:'sintetizar', id, texto, voz, speed}
// Sale:   {tipo:'progreso', fase, loaded, total, fromCache} · {tipo:'listo', info}
//         {tipo:'audio', id, pcm (transferido), sampleRate, phonemes, words, visemes, text, ipa, ms} · {tipo:'error', id?, mensaje}
import { crearKokoro } from '../speech/tts/kokoro/kokoro.mjs';
import { fonemasAVisemas } from '../speech/tts/visemas-es.js';

const CACHE = 'micropersona-tts-kokoro-v1';
let ort = null, motor = null;

/** Lector con Cache Storage y progreso en bytes reales (fase 'descarga'; 'fromCache' si ya estaba). */
function lector(base) {
  return async (ruta, fase) => {
    const url = new URL(ruta.replace(/^Kokoro-82M-v1\.0-ONNX-timestamped\//, ''), base).href; // base = raíz del repositorio (espejo o HF con revisión)
    let cache = null;
    try { cache = await caches.open(CACHE); } catch {}
    const hit = cache && (await cache.match(url));
    if (hit) {
      const b = new Uint8Array(await hit.arrayBuffer());
      if (fase === 'modelo') postMessage({ tipo: 'progreso', fase: 'descarga', loaded: b.length, total: b.length, fromCache: true });
      return b;
    }
    const r = await fetch(url);
    if (!r.ok) throw new Error(`No se pudo bajar ${ruta} (HTTP ${r.status}).`);
    const total = Number(r.headers.get('content-length')) || 0;
    const rd = r.body.getReader(); const partes = []; let n = 0, ult = 0;
    for (;;) {
      const { done, value } = await rd.read();
      if (done) break;
      partes.push(value); n += value.length;
      if (fase === 'modelo' && n - ult > (1 << 20)) { ult = n; postMessage({ tipo: 'progreso', fase: 'descarga', loaded: n, total, fromCache: false }); }
    }
    const b = new Uint8Array(n); let o = 0; for (const p of partes) { b.set(p, o); o += p.length; }
    if (fase === 'modelo') postMessage({ tipo: 'progreso', fase: 'descarga', loaded: n, total: total || n, fromCache: false });
    if (cache) await cache.put(url, new Response(b, { headers: { 'content-type': 'application/octet-stream' } })).catch(() => {});
    return b;
  };
}

// Kokoro (misaki) agrupa diptongos y africadas en un símbolo; para los visemas se vuelven a separar (mitad y mitad).
const EXPANDIR = { I: ['a', 'ɪ'], W: ['a', 'ʊ'], A: ['e', 'ɪ'], O: ['o', 'ʊ'], Y: ['ɔ', 'ɪ'], ʧ: ['tʃ'], ʤ: ['dʒ'] };
function aIpa(fonemas) {
  const out = [];
  for (const f of fonemas) {
    const e = EXPANDIR[f.p];
    if (!e) { out.push(f); continue; }
    if (e.length === 1) { out.push({ ...f, p: e[0] }); continue; }
    const m = (f.start + f.end) / 2;
    out.push({ p: e[0], start: f.start, end: m }, { p: e[1], start: m, end: f.end });
  }
  return out;
}

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.tipo === 'cargar') {
      const t0 = performance.now();
      if (!ort) { ort = await import(`${m.ortBase}ort.wasm.min.mjs`); ort.env.wasm.wasmPaths = m.ortBase; ort.env.logLevel = 'error'; }
      ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(1, m.hilos || 1) : 1;
      postMessage({ tipo: 'progreso', fase: 'carga', loaded: 0, total: null, fromCache: false });
      const sesion = { executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableCpuMemArena: false, enableMemPattern: false };
      motor = await crearKokoro({ ort, leer: lector(m.base), cuant: m.cuant, sesion, voces: [m.voz] });
      const t1 = performance.now();
      postMessage({ tipo: 'progreso', fase: 'calentamiento', loaded: 0, total: 1, fromCache: false });
      await motor.synthesize('Hola.', { voice: m.voz }); // la primera inferencia tarda más
      postMessage({ tipo: 'progreso', fase: 'calentamiento', loaded: 1, total: 1, fromCache: false });
      postMessage({ tipo: 'listo', info: { motor: motor.nombre, cuant: m.cuant, voz: m.voz, hilos: ort.env.wasm.numThreads, ms: { carga: Math.round(t1 - t0), calentamiento: Math.round(performance.now() - t1), ...motor.ms } } });
      return;
    }
    if (m.tipo === 'sintetizar') {
      const t0 = performance.now();
      const r = await motor.synthesize(m.texto, { voice: m.voz, speed: m.speed || 1 });
      const audioSec = r.pcm.length / r.sampleRate;
      const visemes = fonemasAVisemas(aIpa(r.phonemes));
      const ms = performance.now() - t0;
      postMessage({ tipo: 'audio', id: m.id, pcm: r.pcm, sampleRate: r.sampleRate, phonemes: r.phonemes, words: r.words, visemes, text: r.texto, ipa: r.ipa, stats: { synthMs: Math.round(ms), audioSec: +audioSec.toFixed(3), rtf: +(ms / 1000 / audioSec).toFixed(3), g2pMs: r.ms.g2p, inferMs: r.ms.inferencia } }, [r.pcm.buffer]);
      return;
    }
    if (m.tipo === 'liberar') { await motor?.release(); motor = null; postMessage({ tipo: 'liberado' }); }
  } catch (err) {
    postMessage({ tipo: 'error', id: m.id, mensaje: err?.message || String(err) });
  }
};
