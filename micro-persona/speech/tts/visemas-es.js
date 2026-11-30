// visemas-es.js — Fonemas (IPA de g2p-es / espeak es-419) → visemas del español, con sus tiempos reales.
// MicroPersona, MIT. Sirve para cualquier motor de voz que entregue fonemas con tiempos (Piper con
// duraciones, alineación forzada, …): el motor cambia, la tabla no.
//
// Conjunto fijo de visemas (lo consume el mezclador de animación):
//   sil · A · E · I · O · U · MBP · F · S · L · TDN · R · CH · KG
//
// Tabla (fonema → visema) y por qué:
//   a                    → A     boca abierta
//   e ɛ                  → E
//   i ɪ  j (semivocal)   → I     labios estirados; la semivocal de «bien», «aire» se ve como /i/
//   o ɔ                  → O
//   u ʊ  w (semivocal)   → U     labios redondeados («bueno», «auto»)
//   p b β m              → MBP   cierre bilabial; β (b suave entre vocales) solo acerca los labios, pero
//                                se ve como un cierre corto y se agrupa aquí
//   f                    → F     labio inferior contra dientes superiores
//   s z                  → S     dientes casi juntos
//   θ ð                  → TDN   lengua entre/contra los dientes (no hay visema TH en el conjunto)
//   t d n                → TDN
//   l ʎ                  → L
//   ɾ r                  → R
//   tʃ dʒ ʃ ʒ ʝ ɲ        → CH    palatales: ch, y/ll consonante, ñ
//   jj (dos j seguidas)  → CH    así sale la «ll» entre vocales en g2p-es/espeak («calle» → kˈajje)
//   k ɡ g ɣ x ŋ          → KG    velares: c/qu, g, j
//   pausa, signos, ^ $   → sil
//   espacio entre palabras → si le sigue una oclusiva (p b t d k ɡ tʃ) o /m/: el visema de esa consonante.
//                            Medido en el audio: el silencio de la oclusión («y Pablo») cae en el token
//                            de espacio, no en el de la /p/; durante ese silencio los labios ya están
//                            cerrados (MBP) o la lengua ya está en su sitio. Los tiempos no cambian.
//                          → si no, sil si dura ≥ 60 ms (pausa real); si es más corto, se suma al visema
//                            anterior (en el habla seguida no se cierra la boca entre palabras)
//   ˈ ˌ (acento)         → no son sonidos: su tiempo se suma al fonema siguiente (la vocal acentuada)

/** @typedef {'sil'|'A'|'E'|'I'|'O'|'U'|'MBP'|'F'|'S'|'L'|'TDN'|'R'|'CH'|'KG'} Visema */

/** @type {readonly Visema[]} */
export const VISEMAS = Object.freeze(['sil', 'A', 'E', 'I', 'O', 'U', 'MBP', 'F', 'S', 'L', 'TDN', 'R', 'CH', 'KG']);

/** @type {Readonly<Record<string, Visema>>} */
export const TABLA_VISEMAS = Object.freeze({
  a: 'A',
  e: 'E', ɛ: 'E',
  i: 'I', ɪ: 'I', j: 'I',
  o: 'O', ɔ: 'O',
  u: 'U', ʊ: 'U', w: 'U',
  p: 'MBP', b: 'MBP', β: 'MBP', m: 'MBP',
  f: 'F',
  s: 'S', z: 'S',
  θ: 'TDN', ð: 'TDN', t: 'TDN', d: 'TDN', n: 'TDN',
  l: 'L', ʎ: 'L',
  ɾ: 'R', r: 'R',
  tʃ: 'CH', dʒ: 'CH', ʃ: 'CH', ʒ: 'CH', ʝ: 'CH', ɲ: 'CH',
  k: 'KG', ɡ: 'KG', g: 'KG', ɣ: 'KG', x: 'KG', ŋ: 'KG',
});

/** Pausa entre palabras a partir de la cual la boca vuelve a reposo. */
export const UMBRAL_ESPACIO_SIL = 0.06;

const PAUSAS = new Set(['^', '$', ',', '.', '?', '!', ';', ':', '…', '(pausa)', '_']);
/** Consonantes cuya oclusión (silenciosa o casi) puede caer en el espacio que las precede. */
const OCLUSIVAS = new Set(['p', 'b', 't', 'd', 'k', 'ɡ', 'g', 'tʃ', 'dʒ', 'm']);

/**
 * Visema de un fonema (null si no es un sonido: espacio).
 * @param {string} p
 * @returns {Visema|null}
 */
export function visemaDe(p) {
  if (PAUSAS.has(p)) return 'sil';
  if (p === ' ') return null;
  return TABLA_VISEMAS[p] ?? TABLA_VISEMAS[p.normalize('NFC')] ?? 'sil';
}

/**
 * Fonemas con tiempos → visemas con tiempos. Une visemas iguales seguidos. No suaviza ni anticipa:
 * la coarticulación es del mezclador, que recibe aquí los tiempos tal cual salen del motor.
 * @param {{p: string, start: number, end: number}[]} fonemas
 * @returns {{v: Visema, start: number, end: number}[]}
 */
export function fonemasAVisemas(fonemas) {
  /** @type {{v: Visema, start: number, end: number}[]} */
  const out = [];
  const poner = (v, start, end) => {
    const ult = out[out.length - 1];
    if (ult && ult.v === v && Math.abs(ult.end - start) < 1e-6) ult.end = end;
    else out.push({ v, start, end });
  };
  for (let k = 0; k < fonemas.length; k++) {
    const f = fonemas[k];
    let v = visemaDe(f.p);
    // «ll» entre vocales: g2p-es la escribe «jj» → palatal (CH), no dos /i/
    if (f.p === 'j' && (fonemas[k - 1]?.p === 'j' || fonemas[k + 1]?.p === 'j')) v = 'CH';
    if (v === null) { // espacio entre palabras
      const sig = fonemas[k + 1];
      if (sig && OCLUSIVAS.has(sig.p)) v = visemaDe(sig.p); // oclusión anticipada
      else if (f.end - f.start >= UMBRAL_ESPACIO_SIL || !out.length) v = 'sil';
      else { out[out.length - 1].end = f.end; continue; }
    }
    poner(v, f.start, f.end);
  }
  return out;
}
