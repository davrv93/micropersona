// Utilidades de texto de la escucha: normalización, filtro de eco, alucinaciones típicas de Whisper y WER.

/** Minúsculas, sin tildes ni puntuación, espacios simples. */
export function normalizar(t) {
  return String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9ñ\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

export const palabras = (t) => normalizar(t).split(' ').filter(Boolean);

/**
 * ¿El texto oído es el propio personaje que sale por los parlantes? Dos pruebas:
 * 1) bigramas (patrón de la «Entrevista a Rosa»: el eco repite SECUENCIAS de su frase; una pregunta puede compartir
 *    palabras sueltas, no pares seguidos): eco si ≥ 50 % de los pares del texto oído están en lo que dijo;
 * 2) trigramas de letras (eco mal transcrito: «dejen que pensar lo momento…» por «déjame pensarlo un momento…»):
 *    eco si ≥ 72 % de los trigramas del texto oído (≥ 3 palabras) están en lo que dijo, o ≥ 60 % con ≥ 40 % de
 *    bigramas. Calibrado con las frases de prueba: preguntas que reusan palabras del personaje dan ≤ 0,70 de
 *    trigramas y ≤ 0,33 de bigramas; eco mal transcrito, ≥ 0,76, o ≥ 0,46 de bigramas.
 * @param {string} oido @param {string[]} dichos frases recientes del personaje
 */
export function esEco(oido, dichos) {
  return similitudEco(oido, dichos).eco;
}

/** @returns {{eco:boolean, bigramas:number, trigramas:number}} */
export function similitudEco(oido, dichos) {
  const w = palabras(oido);
  const r = dichos && dichos.length ? palabras(dichos.join(' ')) : [];
  if (!w.length || !r.length) return { eco: false, bigramas: 0, trigramas: 0 };
  if (w.length === 1) { const e = r.includes(w[0]); return { eco: e, bigramas: e ? 1 : 0, trigramas: e ? 1 : 0 }; }
  const pares = new Set();
  for (let i = 0; i + 1 < r.length; i++) pares.add(r[i] + ' ' + r[i + 1]);
  let c = 0;
  for (let j = 0; j + 1 < w.length; j++) if (pares.has(w[j] + ' ' + w[j + 1])) c++;
  const bigramas = c / (w.length - 1);
  const trigramas = contencionTrigramas(w.join(' '), dichos.map((d) => normalizar(d)));
  const eco = bigramas >= 0.5 || (w.length >= 3 && (trigramas >= 0.72 || (bigramas >= 0.4 && trigramas >= 0.6)));
  return { eco, bigramas, trigramas };
}

function trigramas(s) {
  const t = ' ' + s + ' ', m = new Map();
  for (let i = 0; i + 3 <= t.length; i++) { const k = t.slice(i, i + 3); m.set(k, (m.get(k) || 0) + 1); }
  return m;
}
/** Fracción de los trigramas de `a` presentes en la mejor de las frases `bs`. */
function contencionTrigramas(a, bs) {
  const A = trigramas(a);
  let n = 0; for (const v of A.values()) n += v;
  let mejor = 0;
  for (const b of bs) {
    const B = trigramas(b); let c = 0;
    for (const [k, v] of A) c += Math.min(v, B.get(k) || 0);
    mejor = Math.max(mejor, c / n);
  }
  return mejor;
}

// Frases que Whisper inventa sobre ruido o silencio en español (vienen de subtítulos de su entrenamiento).
const ALUCINACIONES = [
  'subtitulos realizados por la comunidad de amara org', 'subtitulos por la comunidad de amara org',
  'gracias por ver el video', 'gracias por ver', 'suscribete', 'suscribete al canal', 'musica', 'aplausos',
  'gracias por su atencion', 'y eso es todo', 'hasta la proxima',
];
/** ¿Es una alucinación típica (texto completo) o solo símbolos? */
export function esAlucinacion(t) {
  const n = normalizar(t);
  if (!n) return true;
  if (n.includes('amara org')) return true;
  return ALUCINACIONES.includes(n);
}

/**
 * Corta los bucles de repetición de Whisper («de la estructura de la estructura de la estructura…»): si una secuencia
 * de 1 a 6 palabras se repite seguida 3 veces o más, se deja una sola vez.
 */
export function recortarBucles(texto) {
  const w = String(texto || '').trim().split(/\s+/);
  if (w.length < 6) return String(texto || '').trim();
  const n = (x) => normalizar(x);
  for (let i = 0; i < w.length; i++) {
    for (let k = 1; k <= 6 && i + 3 * k <= w.length; k++) {
      let rep = 1;
      while (i + (rep + 1) * k <= w.length && w.slice(i + rep * k, i + (rep + 1) * k).every((x, j) => n(x) === n(w[i + j]))) rep++;
      if (rep >= 3) {
        const resto = w.slice(i + rep * k);
        return recortarBucles([...w.slice(0, i + k), ...resto].join(' '));
      }
    }
  }
  return w.join(' ');
}

const UNIDADES = ['cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'once', 'doce', 'trece',
  'catorce', 'quince', 'dieciseis', 'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiuno', 'veintidos', 'veintitres',
  'veinticuatro', 'veinticinco', 'veintiseis', 'veintisiete', 'veintiocho', 'veintinueve'];
const DECENAS = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa'];
const CENTENAS = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos', 'setecientos', 'ochocientos', 'novecientos'];
/** Entero (0–999 999) a palabras, sin tildes (para comparar con el texto normalizado). */
export function numeroAPalabras(n) {
  n = Math.floor(n);
  if (n < 30) return UNIDADES[n];
  if (n < 100) return DECENAS[Math.floor(n / 10)] + (n % 10 ? ' y ' + UNIDADES[n % 10] : '');
  if (n === 100) return 'cien';
  if (n < 1000) return CENTENAS[Math.floor(n / 100)] + (n % 100 ? ' ' + numeroAPalabras(n % 100) : '');
  if (n < 1e6) { const m = Math.floor(n / 1000); return (m === 1 ? 'mil' : numeroAPalabras(m) + ' mil') + (n % 1000 ? ' ' + numeroAPalabras(n % 1000) : ''); }
  return String(n);
}

/** Normalización para el WER: la de arriba + cifras a palabras («1500» → «mil quinientos»; «1.500» también). */
export function normalizarWer(t) {
  const conCifras = String(t || '').replace(/(\d)[.,](\d{3})\b/g, '$1$2');
  return normalizar(conCifras).split(' ').map((w) => (/^\d+$/.test(w) ? numeroAPalabras(Number(w)) : w)).join(' ').split(' ').filter(Boolean);
}

/** Tasa de error por palabra (distancia de edición / palabras de la referencia). */
export function wer(referencia, hipotesis) {
  const r = normalizarWer(referencia), h = normalizarWer(hipotesis);
  if (!r.length) return { errores: h.length, palabras: 0, wer: h.length ? 1 : 0 };
  let prev = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const cur = [i];
    for (let j = 1; j <= h.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    prev = cur;
  }
  return { errores: prev[h.length], palabras: r.length, wer: prev[h.length] / r.length };
}
