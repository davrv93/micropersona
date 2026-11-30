// Visemas → parámetros de boca del renderer, con coarticulación.
// Los TIEMPOS vienen del TTS (duraciones nativas de Kokoro, salida `durations` del ONNX «timestamped»); aquí solo se
// decide la FORMA de cada visema y cómo se mezclan los vecinos. Nada de tiempos uniformes por letra.
//
// Coarticulación: en el instante t se mezclan los visemas cercanos con un núcleo gaussiano centrado en cada
// segmento y ponderado por su «dominancia» (idea de Cohen y Massaro, 1993: los labiales y labiodentales dominan,
// las linguales se contagian de los vecinos). Los labios se anticipan unos 30 ms al sonido.
// Regla anatómica: el cierre de M/B/P gana a todo (sonrisa, apertura): dentro de un segmento MBP los labios se
// cierran y la mandíbula se limita.
import { VISEMAS } from '../speech/tts/visemas-es.js';

export { VISEMAS };
export const PARAMS_BOCA = Object.freeze(['jawOpen', 'mouthWide', 'mouthRound', 'lipsClosed', 'upperLipUp', 'lowerLipDown']);

/** Forma de cada visema (0..1). Ajustada a la vista para este renderer; ver docs/micropersona/img/render-visemas.png. */
export const TABLA_BOCA = Object.freeze({
  sil: { jawOpen: 0, mouthWide: 0, mouthRound: 0, lipsClosed: 0.15, upperLipUp: 0, lowerLipDown: 0 },
  A: { jawOpen: 0.62, mouthWide: 0.12, mouthRound: 0, lipsClosed: 0, upperLipUp: 0.1, lowerLipDown: 0.2 },
  E: { jawOpen: 0.38, mouthWide: 0.5, mouthRound: 0, lipsClosed: 0, upperLipUp: 0.12, lowerLipDown: 0.15 },
  I: { jawOpen: 0.22, mouthWide: 0.7, mouthRound: 0, lipsClosed: 0, upperLipUp: 0.1, lowerLipDown: 0.1 },
  O: { jawOpen: 0.45, mouthWide: 0, mouthRound: 0.65, lipsClosed: 0, upperLipUp: 0.05, lowerLipDown: 0.1 },
  U: { jawOpen: 0.2, mouthWide: 0, mouthRound: 0.9, lipsClosed: 0, upperLipUp: 0, lowerLipDown: 0 },
  MBP: { jawOpen: 0, mouthWide: 0.05, mouthRound: 0, lipsClosed: 1, upperLipUp: 0, lowerLipDown: 0 },
  F: { jawOpen: 0.1, mouthWide: 0.2, mouthRound: 0, lipsClosed: 0.35, upperLipUp: 0.3, lowerLipDown: 0 },
  S: { jawOpen: 0.12, mouthWide: 0.4, mouthRound: 0, lipsClosed: 0, upperLipUp: 0.12, lowerLipDown: 0.05 },
  L: { jawOpen: 0.3, mouthWide: 0.22, mouthRound: 0, lipsClosed: 0, upperLipUp: 0.08, lowerLipDown: 0.1 },
  TDN: { jawOpen: 0.2, mouthWide: 0.25, mouthRound: 0, lipsClosed: 0, upperLipUp: 0.08, lowerLipDown: 0.05 },
  R: { jawOpen: 0.26, mouthWide: 0.15, mouthRound: 0.1, lipsClosed: 0, upperLipUp: 0.08, lowerLipDown: 0.08 },
  CH: { jawOpen: 0.15, mouthWide: 0.05, mouthRound: 0.4, lipsClosed: 0, upperLipUp: 0.18, lowerLipDown: 0.05 },
  KG: { jawOpen: 0.3, mouthWide: 0.12, mouthRound: 0, lipsClosed: 0, upperLipUp: 0.05, lowerLipDown: 0.1 },
});

/** Dominancia (cuánto resiste un visema a sus vecinos). */
export const DOMINANCIA = Object.freeze({ sil: 1, A: 1, E: 1, I: 1, O: 1.25, U: 1.3, MBP: 2.2, F: 1.7, S: 0.8, L: 0.7, TDN: 0.6, R: 0.7, CH: 1.1, KG: 0.6 });

export const ANTICIPACION = 0.03; // s: los labios se adelantan al sonido

const NEUTRA = Object.freeze(Object.fromEntries(PARAMS_BOCA.map((p) => [p, 0])));

/**
 * Parámetros de boca en el instante t (segundos desde el inicio del audio del segmento).
 * @param {{v:string,start:number,end:number}[]} visemas  ordenados por tiempo
 * @param {number} t
 * @param {{tabla?:object, intensidad?:number, anticipacion?:number}} [o]
 */
export function bocaEn(visemas, t, { tabla = TABLA_BOCA, intensidad = 1, anticipacion = ANTICIPACION } = {}) {
  if (!visemas?.length) return { ...NEUTRA };
  const tt = t + anticipacion;
  const fin = visemas[visemas.length - 1].end;
  if (tt < visemas[0].start - 0.15 || tt > fin + 0.15) return { ...NEUTRA };
  // búsqueda binaria del segmento actual
  let lo = 0, hi = visemas.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (visemas[m].start <= tt) lo = m; else hi = m - 1; }
  const acc = { ...NEUTRA }; let suma = 0; let cierre = 0;
  for (let i = Math.max(0, lo - 3); i <= Math.min(visemas.length - 1, lo + 3); i++) {
    const s = visemas[i];
    const c = (s.start + s.end) / 2, h = Math.max(0.03, (s.end - s.start) / 2);
    const d = (tt - c) / (h * 1.15);
    let w = Math.exp(-0.5 * d * d) * (DOMINANCIA[s.v] ?? 1);
    if (tt >= s.start && tt <= s.end) w *= 1.6;
    if (w < 1e-4) continue;
    const forma = tabla[s.v] || tabla.sil;
    for (const p of PARAMS_BOCA) acc[p] += w * (forma[p] ?? 0);
    suma += w;
    if (s.v === 'MBP') {
      // cierre labial pleno dentro del segmento, con rampas de 25 ms a cada lado
      const r = 0.025;
      const k = tt < s.start ? 1 - (s.start - tt) / r : tt > s.end ? 1 - (tt - s.end) / r : 1;
      cierre = Math.max(cierre, Math.max(0, Math.min(1, k)));
    }
  }
  if (suma <= 0) return { ...NEUTRA };
  const out = {};
  for (const p of PARAMS_BOCA) out[p] = (acc[p] / suma) * (p === 'lipsClosed' ? 1 : intensidad);
  out.lipsClosed = Math.max(out.lipsClosed, cierre);
  return limitarBoca(out);
}

/** Límites anatómicos de la boca: el cierre labial manda sobre la apertura y el redondeo. */
export function limitarBoca(b) {
  const lc = Math.min(1, Math.max(0, b.lipsClosed || 0));
  const c = (x) => Math.min(1, Math.max(0, x || 0));
  return {
    jawOpen: c(b.jawOpen) * (1 - 0.9 * lc),
    mouthWide: c(b.mouthWide) * (1 - 0.5 * lc),
    mouthRound: c(b.mouthRound) * (1 - 0.6 * lc),
    lipsClosed: lc,
    upperLipUp: c(b.upperLipUp) * (1 - 0.8 * lc),
    lowerLipDown: c(b.lowerLipDown) * (1 - 0.9 * lc),
  };
}

// ——— visemes.bin (paquete .persona) ———
// 'MPVS' | u16 versión | u16 nVisemas | u16 nParams | u16 reservado | float32[nVisemas·nParams] (orden VISEMAS × PARAMS_BOCA)

export function serializarVisemas(tabla = TABLA_BOCA) {
  const buf = new ArrayBuffer(12 + VISEMAS.length * PARAMS_BOCA.length * 4);
  const dv = new DataView(buf);
  [0x4d, 0x50, 0x56, 0x53].forEach((b, i) => dv.setUint8(i, b));
  dv.setUint16(4, 1, true); dv.setUint16(6, VISEMAS.length, true); dv.setUint16(8, PARAMS_BOCA.length, true);
  const f = new Float32Array(buf, 12);
  VISEMAS.forEach((v, i) => PARAMS_BOCA.forEach((p, j) => { f[i * PARAMS_BOCA.length + j] = tabla[v]?.[p] ?? 0; }));
  return buf;
}

export function leerVisemas(buf) {
  const dv = new DataView(buf);
  if (dv.byteLength < 12 || String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)) !== 'MPVS') throw new Error('visemes.bin no válido');
  const nv = dv.getUint16(6, true), np = dv.getUint16(8, true);
  if (dv.getUint16(4, true) !== 1 || nv !== VISEMAS.length || np !== PARAMS_BOCA.length || dv.byteLength !== 12 + nv * np * 4) throw new Error('visemes.bin: versión o tamaño no admitidos');
  const f = new Float32Array(buf.slice(12));
  const tabla = {};
  VISEMAS.forEach((v, i) => { tabla[v] = {}; PARAMS_BOCA.forEach((p, j) => { const x = f[i * np + j]; if (!(x >= 0 && x <= 1)) throw new Error('visemes.bin: valor fuera de rango'); tabla[v][p] = x; }); });
  return tabla;
}
