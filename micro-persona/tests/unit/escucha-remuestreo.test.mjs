// Prueba del remuestreador del AudioWorklet de captura (se carga en Node con un AudioWorkletProcessor simulado).
//   node --test micro-persona/tests/unit/escucha-remuestreo.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

let importes = 0;
async function crearProcesador(hz) {
  let Clase = null;
  globalThis.sampleRate = hz;
  globalThis.AudioWorkletProcessor = class { constructor() { this.port = { postMessage() {}, onmessage: null }; } };
  globalThis.registerProcessor = (_n, C) => { Clase = C; };
  await import(`../../speech/mic/captura-worklet.js?hz=${hz}&n=${importes++}`);
  const p = new Clase({ processorOptions: { trama: 512 } });
  const salida = [];
  p.salida = { postMessage: (m) => salida.push(m) };
  return { p, salida };
}

/** Pasa `x` (a `hz`) por el procesador en bloques de 128 y devuelve lo emitido a 16 kHz. */
async function pasar(hz, x) {
  const { p, salida } = await crearProcesador(hz);
  for (let i = 0; i + 128 <= x.length; i += 128) p.process([[x.subarray(i, i + 128)]]);
  const n = salida.reduce((a, m) => a + m.datos.length, 0);
  const y = new Float32Array(n); let o = 0;
  for (const m of salida) { y.set(m.datos, o); o += m.datos.length; }
  return { y, salida };
}

const seno = (hz, f, seg, a = 0.5) => Float32Array.from({ length: Math.round(hz * seg) }, (_, i) => a * Math.sin(2 * Math.PI * f * i / hz));
/** Amplitud de la componente de frecuencia f (correlación con seno y coseno). */
function amplitud(y, f, hz = 16000) {
  let s = 0, c = 0; for (let i = 0; i < y.length; i++) { s += y[i] * Math.sin(2 * Math.PI * f * i / hz); c += y[i] * Math.cos(2 * Math.PI * f * i / hz); }
  return 2 * Math.hypot(s, c) / y.length;
}

for (const hz of [48000, 44100, 16000]) {
  test(`remuestreo ${hz} → 16 kHz: duración, tono de 1 kHz intacto, tramas de 512 con índice`, async () => {
    const { y, salida } = await pasar(hz, seno(hz, 1000, 2));
    assert.ok(Math.abs(y.length - 32000) <= 512 + 64, `≈ 2 s a 16 kHz (${y.length})`);
    const a = amplitud(y.subarray(2000), 1000);
    assert.ok(a > 0.48 && a < 0.52, `amplitud de 1 kHz ≈ 0,5 (${a.toFixed(3)})`);
    salida.forEach((m, k) => { assert.equal(m.datos.length, 512); assert.equal(m.muestra, k * 512); });
  });
}

test('antialias: un tono de 12 kHz a 48 kHz no se pliega a 4 kHz', async () => {
  const { y } = await pasar(48000, seno(48000, 12000, 1));
  assert.ok(amplitud(y.subarray(1000), 4000) < 0.01, 'sin alias audible');
});
