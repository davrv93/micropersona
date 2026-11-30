// Biblioteca de movimientos: 12 perfiles × 3–5 variantes guardados como PARÁMETROS y CURVAS (no como videos).
// Cada variante define objetivos de expresión, pose base y amplitud de los micromovimientos de cabeza, la
// conducta de la mirada (fijaciones, sesgo, amplitud de sacadas), la frecuencia de parpadeo y gestos opcionales.
// El mezclador (motion-mixer.js) los combina en capas con semilla: nada se repite como un bucle idéntico.
//
// Referencias de las cifras (orden de magnitud, no calibración fina):
//  - parpadeo espontáneo: ~17/min en reposo, ~26/min conversando, ~4,5/min leyendo (Bentivoglio et al., 1997);
//  - desviar la mirada al pensar o recordar (Glenberg, Schroeder y Robertson, 1998; Doherty-Sneddon y Phelps, 2005);
//  - fijaciones de 200–700 ms y sacadas de 20–80 ms; la cabeza acompaña a la mirada con retraso (Freedman, 2008);
//  - asentimientos de escucha (backchannel) cada pocos segundos, de 2–5° (Hadar et al., 1985).
// Intensidades moderadas a propósito: sin expresiones exageradas automáticas.

export const ESQUEMA_MOVIMIENTO = 'micropersona/motion@1';

export const PERFILES = Object.freeze(['IDLE', 'LISTENING', 'READING', 'LISTENING_NOD', 'THINKING', 'ANALYZING', 'UNDERSTANDING', 'SMILING', 'SURPRISED', 'SPEAKING', 'PAUSING', 'INTERRUPTED']);

/** Curvas de gestos: claves Hermite [t (0..1), valor]; duración en ms. Se suman a la pose. */
export const GESTOS = Object.freeze({
  nod: { dur: 720, curvas: { headPitch: [[0, 0], [0.32, 3.6], [0.68, -0.8], [1, 0]] } },
  subtle_nod: { dur: 620, curvas: { headPitch: [[0, 0], [0.35, 2.0], [0.75, -0.4], [1, 0]] } },
  double_nod: { dur: 1150, curvas: { headPitch: [[0, 0], [0.2, 2.8], [0.42, 0.2], [0.62, 2.4], [0.85, -0.4], [1, 0]] } },
  head_tilt: { dur: 1600, curvas: { headRoll: [[0, 0], [0.3, 2.6], [0.75, 2.2], [1, 0]] } },
  brow_raise: { dur: 900, curvas: { browInnerUp: [[0, 0], [0.25, 0.35], [0.7, 0.28], [1, 0]], browOuterUpL: [[0, 0], [0.25, 0.25], [0.7, 0.2], [1, 0]], browOuterUpR: [[0, 0], [0.25, 0.25], [0.7, 0.2], [1, 0]] } },
  smile_soft: { dur: 1800, curvas: { smile: [[0, 0], [0.3, 0.28], [0.75, 0.24], [1, 0]] } },
  pullback: { dur: 650, curvas: { headPitch: [[0, 0], [0.3, -1.6], [1, 0]], headY: [[0, 0], [0.3, -0.012], [1, 0]], browInnerUp: [[0, 0], [0.3, 0.18], [1, 0]] } },
});

const V = (id, profile, o) => Object.freeze({ id, profile, trans: 450, blink: { rate: 17 }, expr: {}, head: { pitch: 0, yaw: 0, roll: 0, amp: [0.9, 0.7, 0.5], vel: 1 }, gaze: { x: 0, y: 0, amp: [0.12, 0.08], fix: [600, 1800], mode: 'camara' }, gesto: null, ...o });

/** @type {Record<string, ReadonlyArray<object>>} */
export const BIBLIOTECA = Object.freeze({
  IDLE: [
    V('idle-natural-01', 'IDLE', { expr: { smile: 0.04 }, head: { pitch: 0.3, yaw: 0, roll: 0, amp: [1.1, 0.8, 0.6], vel: 0.8 }, gaze: { x: 0, y: 0.02, amp: [0.22, 0.1], fix: [700, 2600], mode: 'deriva' } }),
    V('idle-natural-02', 'IDLE', { expr: { smile: 0.06, browInnerUp: 0.03 }, head: { pitch: -0.2, yaw: 0.6, roll: 0.4, amp: [1.3, 0.7, 0.7], vel: 0.7 }, gaze: { x: 0.08, y: 0, amp: [0.25, 0.12], fix: [800, 3000], mode: 'deriva' } }),
    V('idle-natural-03', 'IDLE', { expr: { smile: 0.02 }, head: { pitch: 0.5, yaw: -0.5, roll: -0.3, amp: [1.0, 0.9, 0.5], vel: 0.9 }, gaze: { x: -0.05, y: 0.04, amp: [0.2, 0.1], fix: [600, 2400], mode: 'deriva' }, blink: { rate: 15 } }),
  ],
  LISTENING: [
    V('listening-attentive-01', 'LISTENING', { expr: { browInnerUp: 0.06, eyeWide: 0.08 }, head: { pitch: 0.6, yaw: 0, roll: 1.2, amp: [0.6, 0.5, 0.4], vel: 0.7 }, gaze: { x: 0, y: 0, amp: [0.06, 0.05], fix: [900, 2600], mode: 'camara' }, blink: { rate: 20 } }),
    V('listening-attentive-02', 'LISTENING', { expr: { browInnerUp: 0.04, smile: 0.05 }, head: { pitch: 0.9, yaw: 0.8, roll: -1.0, amp: [0.5, 0.5, 0.4], vel: 0.6 }, gaze: { x: 0, y: 0, amp: [0.05, 0.05], fix: [1000, 3000], mode: 'camara' }, blink: { rate: 19 } }),
    V('listening-attentive-03', 'LISTENING', { expr: { eyeWide: 0.05 }, head: { pitch: 0.3, yaw: -0.6, roll: 1.8, amp: [0.6, 0.6, 0.5], vel: 0.8 }, gaze: { x: 0, y: 0, amp: [0.07, 0.05], fix: [800, 2200], mode: 'camara' }, blink: { rate: 21 } }),
  ],
  READING: [
    V('reading-01', 'READING', { expr: { browDown: 0.06 }, head: { pitch: 2.4, yaw: 0, roll: 0, amp: [0.4, 0.3, 0.3], vel: 0.6 }, gaze: { x: 0, y: 0.55, amp: [0.35, 0.06], fix: [180, 320], mode: 'lectura' }, blink: { rate: 6 } }),
    V('reading-02', 'READING', { expr: { browDown: 0.04, browInnerUp: 0.03 }, head: { pitch: 3.0, yaw: 0.8, roll: 0.5, amp: [0.4, 0.3, 0.3], vel: 0.6 }, gaze: { x: 0.05, y: 0.6, amp: [0.32, 0.06], fix: [200, 360], mode: 'lectura' }, blink: { rate: 5 } }),
    V('reading-03', 'READING', { expr: { browDown: 0.08 }, head: { pitch: 2.0, yaw: -0.6, roll: -0.4, amp: [0.5, 0.3, 0.3], vel: 0.6 }, gaze: { x: -0.04, y: 0.5, amp: [0.38, 0.07], fix: [170, 300], mode: 'lectura' }, blink: { rate: 5 } }),
  ],
  LISTENING_NOD: [
    V('listening-nod-01', 'LISTENING_NOD', { expr: { browInnerUp: 0.05, smile: 0.06 }, head: { pitch: 0.6, yaw: 0, roll: 1.0, amp: [0.5, 0.4, 0.4], vel: 0.7 }, gaze: { x: 0, y: 0, amp: [0.05, 0.05], fix: [900, 2400], mode: 'camara' }, blink: { rate: 20 }, gesto: { nombre: 'subtle_nod', alEntrar: true } }),
    V('listening-nod-02', 'LISTENING_NOD', { expr: { browInnerUp: 0.04, smile: 0.08 }, head: { pitch: 0.8, yaw: 0.5, roll: -0.8, amp: [0.5, 0.4, 0.4], vel: 0.7 }, gaze: { x: 0, y: 0, amp: [0.05, 0.04], fix: [1000, 2600], mode: 'camara' }, blink: { rate: 19 }, gesto: { nombre: 'nod', alEntrar: true } }),
    V('listening-nod-03', 'LISTENING_NOD', { expr: { eyeWide: 0.04, smile: 0.05 }, head: { pitch: 0.4, yaw: -0.4, roll: 1.4, amp: [0.5, 0.4, 0.4], vel: 0.8 }, gaze: { x: 0, y: 0, amp: [0.06, 0.05], fix: [800, 2200], mode: 'camara' }, blink: { rate: 21 }, gesto: { nombre: 'double_nod', alEntrar: true } }),
  ],
  THINKING: [
    V('thinking-subtle-01', 'THINKING', { trans: 600, expr: { browInnerUp: 0.1, browDown: 0.04 }, head: { pitch: -1.2, yaw: 2.0, roll: 1.0, amp: [0.6, 0.5, 0.4], vel: 0.6 }, gaze: { x: 0.45, y: -0.4, amp: [0.1, 0.08], fix: [900, 2200], mode: 'aversion' }, blink: { rate: 12 } }),
    V('thinking-subtle-02', 'THINKING', { trans: 600, expr: { browInnerUp: 0.08, upperLipUp: 0.02 }, head: { pitch: -0.8, yaw: -1.8, roll: -1.2, amp: [0.6, 0.5, 0.4], vel: 0.6 }, gaze: { x: -0.45, y: -0.35, amp: [0.1, 0.08], fix: [900, 2400], mode: 'aversion' }, blink: { rate: 12 } }),
    V('thinking-subtle-03', 'THINKING', { trans: 650, expr: { browDown: 0.08 }, head: { pitch: 1.6, yaw: 1.2, roll: 0.6, amp: [0.5, 0.4, 0.4], vel: 0.6 }, gaze: { x: 0.35, y: 0.4, amp: [0.1, 0.06], fix: [1000, 2600], mode: 'aversion' }, blink: { rate: 10 } }),
    V('thinking-subtle-04', 'THINKING', { trans: 600, expr: { browInnerUp: 0.12 }, head: { pitch: -1.6, yaw: 0.4, roll: 0, amp: [0.5, 0.5, 0.3], vel: 0.6 }, gaze: { x: 0.1, y: -0.5, amp: [0.12, 0.06], fix: [800, 2000], mode: 'aversion' }, blink: { rate: 11 } }),
  ],
  ANALYZING: [
    V('analyzing-01', 'ANALYZING', { expr: { browDown: 0.16, eyeWide: -0.1 }, head: { pitch: 1.4, yaw: 0.4, roll: 0, amp: [0.35, 0.3, 0.25], vel: 0.5 }, gaze: { x: 0.08, y: 0.25, amp: [0.06, 0.05], fix: [1200, 2800], mode: 'aversion' }, blink: { rate: 9 } }),
    V('analyzing-02', 'ANALYZING', { expr: { browDown: 0.12, browInnerUp: 0.04 }, head: { pitch: 0.8, yaw: -0.8, roll: 0.8, amp: [0.35, 0.3, 0.25], vel: 0.5 }, gaze: { x: -0.12, y: 0.2, amp: [0.06, 0.05], fix: [1200, 3000], mode: 'aversion' }, blink: { rate: 8 } }),
    V('analyzing-03', 'ANALYZING', { expr: { browDown: 0.14 }, head: { pitch: 1.0, yaw: 0, roll: -0.6, amp: [0.3, 0.3, 0.2], vel: 0.5 }, gaze: { x: 0, y: 0.3, amp: [0.05, 0.04], fix: [1400, 3200], mode: 'aversion' }, blink: { rate: 8 } }),
  ],
  UNDERSTANDING: [
    V('understanding-01', 'UNDERSTANDING', { trans: 350, expr: { smile: 0.18, browInnerUp: 0.06 }, head: { pitch: 0.4, yaw: 0, roll: 0.8, amp: [0.5, 0.4, 0.3], vel: 0.7 }, gesto: { nombre: 'subtle_nod', alEntrar: true } }),
    V('understanding-02', 'UNDERSTANDING', { trans: 350, expr: { smile: 0.14, eyeWide: 0.04 }, head: { pitch: 0.6, yaw: 0.6, roll: -0.6, amp: [0.5, 0.4, 0.3], vel: 0.7 }, gesto: { nombre: 'nod', alEntrar: true } }),
    V('understanding-03', 'UNDERSTANDING', { trans: 350, expr: { smile: 0.2 }, head: { pitch: 0.2, yaw: -0.5, roll: 1.2, amp: [0.5, 0.4, 0.3], vel: 0.7 }, gesto: { nombre: 'double_nod', alEntrar: true } }),
  ],
  SMILING: [
    V('smile-light-01', 'SMILING', { trans: 500, expr: { smile: 0.42, eyeWide: -0.04 }, head: { pitch: 0.2, yaw: 0, roll: 1.0, amp: [0.8, 0.6, 0.5], vel: 0.8 } }),
    V('smile-light-02', 'SMILING', { trans: 550, expr: { smile: 0.34, browInnerUp: 0.04 }, head: { pitch: -0.3, yaw: 0.8, roll: -0.8, amp: [0.8, 0.6, 0.5], vel: 0.8 } }),
    V('smile-light-03', 'SMILING', { trans: 500, expr: { smile: 0.5 }, head: { pitch: 0.4, yaw: -0.6, roll: 1.6, amp: [0.9, 0.6, 0.5], vel: 0.8 } }),
  ],
  SURPRISED: [
    V('surprised-subtle-01', 'SURPRISED', { trans: 220, expr: { browInnerUp: 0.4, browOuterUpL: 0.32, browOuterUpR: 0.32, eyeWide: 0.3 }, head: { pitch: -1.0, yaw: 0, roll: 0, amp: [0.4, 0.4, 0.3], vel: 0.9 }, blink: { rate: 8 } }),
    V('surprised-subtle-02', 'SURPRISED', { trans: 240, expr: { browInnerUp: 0.34, browOuterUpL: 0.26, browOuterUpR: 0.3, eyeWide: 0.24, smile: 0.08 }, head: { pitch: -1.4, yaw: 0.6, roll: 0.6, amp: [0.4, 0.4, 0.3], vel: 0.9 }, blink: { rate: 8 } }),
    V('surprised-subtle-03', 'SURPRISED', { trans: 220, expr: { browInnerUp: 0.3, browOuterUpL: 0.3, browOuterUpR: 0.24, eyeWide: 0.28 }, head: { pitch: -0.8, yaw: -0.5, roll: -0.6, amp: [0.4, 0.4, 0.3], vel: 0.9 }, blink: { rate: 9 } }),
  ],
  SPEAKING: [
    V('speaking-01', 'SPEAKING', { trans: 300, expr: { browInnerUp: 0.04, smile: 0.06 }, head: { pitch: 0, yaw: 0, roll: 0.6, amp: [1.4, 1.0, 0.7], vel: 1.2 }, gaze: { x: 0, y: 0, amp: [0.16, 0.1], fix: [700, 2200], mode: 'conversacion' }, blink: { rate: 24 } }),
    V('speaking-02', 'SPEAKING', { trans: 300, expr: { smile: 0.1 }, head: { pitch: 0.4, yaw: 0.6, roll: -0.6, amp: [1.6, 1.0, 0.8], vel: 1.3 }, gaze: { x: 0, y: 0, amp: [0.18, 0.1], fix: [600, 2000], mode: 'conversacion' }, blink: { rate: 26 } }),
    V('speaking-03', 'SPEAKING', { trans: 300, expr: { browInnerUp: 0.06 }, head: { pitch: -0.2, yaw: -0.6, roll: 1.0, amp: [1.2, 1.1, 0.7], vel: 1.1 }, gaze: { x: 0, y: 0, amp: [0.15, 0.1], fix: [800, 2400], mode: 'conversacion' }, blink: { rate: 25 } }),
    V('speaking-04', 'SPEAKING', { trans: 300, expr: { smile: 0.08, browInnerUp: 0.03 }, head: { pitch: 0.2, yaw: 0, roll: 0, amp: [1.5, 0.9, 0.9], vel: 1.2 }, gaze: { x: 0, y: 0, amp: [0.17, 0.12], fix: [700, 2100], mode: 'conversacion' }, blink: { rate: 23 } }),
  ],
  PAUSING: [
    V('pausing-01', 'PAUSING', { trans: 250, expr: { smile: 0.05 }, head: { pitch: 0.5, yaw: 0, roll: 0.4, amp: [0.6, 0.5, 0.4], vel: 0.8 }, gaze: { x: 0.1, y: 0.1, amp: [0.1, 0.08], fix: [500, 1400], mode: 'conversacion' }, blink: { rate: 22 } }),
    V('pausing-02', 'PAUSING', { trans: 250, expr: { browInnerUp: 0.04 }, head: { pitch: 0.8, yaw: 0.6, roll: -0.4, amp: [0.6, 0.5, 0.4], vel: 0.8 }, gaze: { x: -0.1, y: 0.15, amp: [0.1, 0.08], fix: [500, 1400], mode: 'conversacion' }, blink: { rate: 22 } }),
    V('pausing-03', 'PAUSING', { trans: 250, expr: { smile: 0.03 }, head: { pitch: 0.3, yaw: -0.4, roll: 0.8, amp: [0.6, 0.5, 0.4], vel: 0.8 }, gaze: { x: 0, y: 0.05, amp: [0.12, 0.08], fix: [500, 1500], mode: 'conversacion' }, blink: { rate: 23 } }),
  ],
  INTERRUPTED: [
    V('interrupted-01', 'INTERRUPTED', { trans: 160, expr: { browInnerUp: 0.16, eyeWide: 0.1 }, head: { pitch: -0.4, yaw: 0, roll: 0, amp: [0.3, 0.3, 0.2], vel: 1 }, gaze: { x: 0, y: 0, amp: [0.04, 0.04], fix: [900, 1600], mode: 'camara' }, gesto: { nombre: 'pullback', alEntrar: true } }),
    V('interrupted-02', 'INTERRUPTED', { trans: 160, expr: { browInnerUp: 0.12, browOuterUpL: 0.06, browOuterUpR: 0.06 }, head: { pitch: -0.2, yaw: 0.4, roll: 0.6, amp: [0.3, 0.3, 0.2], vel: 1 }, gaze: { x: 0, y: 0, amp: [0.04, 0.04], fix: [900, 1600], mode: 'camara' }, gesto: { nombre: 'pullback', alEntrar: true } }),
    V('interrupted-03', 'INTERRUPTED', { trans: 160, expr: { browInnerUp: 0.14, eyeWide: 0.06 }, head: { pitch: -0.6, yaw: -0.4, roll: -0.4, amp: [0.3, 0.3, 0.2], vel: 1 }, gaze: { x: 0, y: 0, amp: [0.04, 0.04], fix: [900, 1600], mode: 'camara' }, gesto: { nombre: 'pullback', alEntrar: true } }),
  ],
});

/** Límites anatómicos y de estilo para los parámetros de las variantes (y de los .motion importados). */
export const LIMITES_VARIANTE = Object.freeze({
  expr: { smile: [0, 0.6], browInnerUp: [0, 0.5], browOuterUpL: [0, 0.5], browOuterUpR: [0, 0.5], browDown: [0, 0.4], eyeWide: [-0.3, 0.4], upperLipUp: [0, 0.2] },
  head: { pitch: [-5, 5], yaw: [-5, 5], roll: [-4, 4], amp: [0, 2.5], vel: [0.2, 2] },
  gaze: { x: [-0.8, 0.8], y: [-0.8, 0.8], amp: [0, 0.6], fix: [100, 6000] },
  blink: { rate: [2, 40] },
  trans: [80, 1500],
});

const enRango = (x, [a, b]) => typeof x === 'number' && Number.isFinite(x) && x >= a && x <= b;
const MODOS_MIRADA = ['camara', 'deriva', 'lectura', 'aversion', 'conversacion'];

/** Valida una variante (o un archivo .motion completo). Devuelve la lista de errores. */
export function validarVariante(v, ruta = 'variante') {
  const e = [];
  if (!v || typeof v !== 'object') return [`${ruta}: no es un objeto`];
  if (typeof v.id !== 'string' || !/^[a-z0-9-]{3,40}$/.test(v.id)) e.push(`${ruta}: id no válido`);
  if (!PERFILES.includes(v.profile)) e.push(`${ruta}: perfil desconocido`);
  if (!enRango(v.trans, LIMITES_VARIANTE.trans)) e.push(`${ruta}: trans fuera de rango`);
  for (const [k, x] of Object.entries(v.expr || {})) if (!LIMITES_VARIANTE.expr[k] || !enRango(x, LIMITES_VARIANTE.expr[k])) e.push(`${ruta}: expr.${k} no permitido o fuera de rango`);
  const h = v.head || {};
  for (const k of ['pitch', 'yaw', 'roll']) if (!enRango(h[k], LIMITES_VARIANTE.head[k])) e.push(`${ruta}: head.${k} fuera de rango`);
  if (!Array.isArray(h.amp) || h.amp.length !== 3 || !h.amp.every((x) => enRango(x, LIMITES_VARIANTE.head.amp))) e.push(`${ruta}: head.amp no válido`);
  if (!enRango(h.vel, LIMITES_VARIANTE.head.vel)) e.push(`${ruta}: head.vel fuera de rango`);
  const g = v.gaze || {};
  if (!enRango(g.x, LIMITES_VARIANTE.gaze.x) || !enRango(g.y, LIMITES_VARIANTE.gaze.y)) e.push(`${ruta}: gaze fuera de rango`);
  if (!Array.isArray(g.amp) || g.amp.length !== 2 || !g.amp.every((x) => enRango(x, LIMITES_VARIANTE.gaze.amp))) e.push(`${ruta}: gaze.amp no válido`);
  if (!Array.isArray(g.fix) || g.fix.length !== 2 || !g.fix.every((x) => enRango(x, LIMITES_VARIANTE.gaze.fix)) || g.fix[0] > g.fix[1]) e.push(`${ruta}: gaze.fix no válido`);
  if (!MODOS_MIRADA.includes(g.mode)) e.push(`${ruta}: gaze.mode no válido`);
  if (!enRango(v.blink?.rate, LIMITES_VARIANTE.blink.rate)) e.push(`${ruta}: blink.rate fuera de rango`);
  if (v.gesto != null) {
    if (!GESTOS[v.gesto.nombre]) e.push(`${ruta}: gesto no registrado`);
    if (v.gesto.cada && !(Array.isArray(v.gesto.cada) && v.gesto.cada.length === 2 && v.gesto.cada.every((x) => enRango(x, [500, 20000])))) e.push(`${ruta}: gesto.cada no válido`);
  }
  const permitidas = new Set(['id', 'profile', 'trans', 'expr', 'head', 'gaze', 'blink', 'gesto']);
  for (const k of Object.keys(v)) if (!permitidas.has(k)) e.push(`${ruta}: campo desconocido «${k}»`);
  return e;
}

/** Valida un archivo .motion del paquete: {schema, profile, seed, variants:[variante…]} */
export function validarMovimiento(m) {
  if (!m || m.schema !== ESQUEMA_MOVIMIENTO) return ['esquema no válido'];
  const e = [];
  if (!PERFILES.includes(m.profile)) e.push('perfil desconocido');
  if (!Number.isInteger(m.seed) || m.seed < 0 || m.seed > 4294967295) e.push('semilla no válida');
  if (!Array.isArray(m.variants) || m.variants.length < 1 || m.variants.length > 5) e.push('entre 1 y 5 variantes');
  else m.variants.forEach((v, i) => { e.push(...validarVariante(v, `variants[${i}]`)); if (v.profile !== m.profile) e.push(`variants[${i}]: perfil distinto`); });
  for (const k of Object.keys(m)) if (!['schema', 'profile', 'seed', 'variants'].includes(k)) e.push(`campo desconocido «${k}»`);
  return e;
}

/** Generador pseudoaleatorio con semilla (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** Los .motion de un personaje: las variantes de cada perfil en un orden propio de su semilla. */
export function movimientosDePersonaje(seed = 0) {
  return PERFILES.map((p, i) => {
    const r = rng((seed ^ Math.imul(i + 1, 0x9e3779b1)) >>> 0);
    const vs = [...BIBLIOTECA[p]].map((v) => [r(), v]).sort((a, b) => a[0] - b[0]).map(([, v]) => JSON.parse(JSON.stringify(v)));
    return { schema: ESQUEMA_MOVIMIENTO, profile: p, seed: seed >>> 0, variants: vs };
  });
}

/** Valor de una curva Hermite (Catmull-Rom con tangentes de vecinos) en u ∈ [0,1]. */
export function curva(claves, u) {
  if (u <= claves[0][0]) return claves[0][1];
  const n = claves.length;
  if (u >= claves[n - 1][0]) return claves[n - 1][1];
  let i = 0; while (i < n - 2 && claves[i + 1][0] < u) i++;
  const [t0, p0] = claves[i], [t1, p1] = claves[i + 1];
  const h = t1 - t0, s = (u - t0) / h;
  const m0 = i > 0 ? ((p1 - claves[i - 1][1]) / (t1 - claves[i - 1][0])) * h : 0;
  const m1 = i + 2 < n ? ((claves[i + 2][1] - p0) / (claves[i + 2][0] - t0)) * h : 0;
  const s2 = s * s, s3 = s2 * s;
  return (2 * s3 - 3 * s2 + 1) * p0 + (s3 - 2 * s2 + s) * m0 + (-2 * s3 + 3 * s2) * p1 + (s3 - s2) * m1;
}
