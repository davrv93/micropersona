// Retargeting de pose → posiciones objetivo de los vértices de la malla del retrato (render-malla.js).
// Reglas geométricas explícitas (no aprendidas, no neuronales):
//   • cabeza: rotación 3D de los landmarks con su z de MediaPipe alrededor de un pivote detrás del rostro,
//     proyección ortográfica; las anclas (cabello/cuello) siguen con peso decreciente y el borde queda fijo;
//   • párpados: el contorno superior baja hasta una línea de cierre cerca del inferior (la abertura del ojo
//     se colapsa y la piel del párpado la cubre); los anillos del párpado reparten el estiramiento;
//   • mirada: el iris se traslada dentro del ojo y conserva su posición relativa entre ambos párpados;
//   • cejas, sonrisa, E/I (ancho), O/U (redondo), labio superior/inferior: desplazamientos en el marco del
//     rostro proporcionales a la distancia interocular o al ancho de boca, arrastrando la piel vecina;
//   • mandíbula: campo de descenso suave bajo la línea de las comisuras;
//   • lipsClosed se aplica AL FINAL sobre la posición ya deformada: los labios internos se encuentran aunque
//     haya sonrisa o mandíbula abierta (M/B/P).
//
// Convención (pantalla): +x derecha de la imagen, +y abajo.
//   headYaw > 0: la nariz va hacia la derecha de la imagen. headPitch > 0: mira hacia abajo (barbilla al pecho).
//   headRoll > 0: inclinación horaria en la imagen. headX/headY: fracción del ancho de cara (+ = derecha/abajo).
//   gazeX > 0: el iris va a la derecha de la imagen; gazeY > 0: mira hacia abajo.
//   L/R = del sujeto: blinkL/browOuterUpL = ojo/ceja IZQUIERDO del sujeto = lado DERECHO de la imagen.

import { OJO, LABIOS, CEJA, MEJILLAS } from './geometria-indices.js';
import { CLASE } from './render-malla.js';

/** Todos los parámetros admitidos con su valor neutro. */
export const POSE_NEUTRA = Object.freeze({
  headYaw: 0, headPitch: 0, headRoll: 0, headX: 0, headY: 0, breath: 0,
  blinkL: 0, blinkR: 0, eyeWide: 0, gazeX: 0, gazeY: 0,
  browInnerUp: 0, browOuterUpL: 0, browOuterUpR: 0, browDown: 0,
  smile: 0, frown: 0, jawOpen: 0, mouthWide: 0, mouthRound: 0, lipsClosed: 0, upperLipUp: 0, lowerLipDown: 0,
});

const c01 = (v) => (v > 0 ? (v < 1 ? v : 1) : 0);
const c11 = (v) => (v > -1 ? (v < 1 ? v : 1) : -1);
const smooth = (t) => t * t * (3 - 2 * t);

function prepararArrastre(x0, y0, handles, targets, sigma, phi0) {
  const T = [], Hh = [], Wt = [];
  for (const t of targets) {
    let suma = 0; const tmp = [];
    for (const h of handles) {
      const d = Math.hypot(x0[t] - x0[h], y0[t] - y0[h]);
      const f = Math.exp(-((d / sigma) ** 2));
      if (f > 0.004) { tmp.push([h, f]); suma += f; }
    }
    const nrm = 1 / (suma + phi0);
    for (const [h, f] of tmp) { T.push(t); Hh.push(h); Wt.push(f * nrm); }
  }
  return { t: Int32Array.from(T), h: Int32Array.from(Hh), w: Float32Array.from(Wt) };
}
function aplicarArrastre(A, sx, sy, dx, dy, k = 1) {
  const { t, h, w } = A;
  for (let i = 0; i < t.length; i++) { const f = w[i] * k; dx[t[i]] += f * sx[h[i]]; dy[t[i]] += f * sy[h[i]]; }
}

/**
 * Prepara las tablas del retargeting para una malla.
 * @param {ReturnType<import('./render-malla.js').construirMalla>} m
 */
export function crearRetargeting(m) {
  const F = m.marco, N = m.N, v = (i) => m.verticeDe[i];
  const { x0, y0 } = m;
  const lu = new Float32Array(N), lv = new Float32Array(N);
  for (let k = 0; k < N; k++) { const [a, b] = F.local(x0[k], y0[k]); lu[k] = a; lv[k] = b; }
  const rostro = []; for (let k = 0; k < N; k++) if (m.clase[k] === CLASE.ROSTRO) rostro.push(k);

  // --- ojos
  const ojos = {};
  for (const [nombre, o] of [['der', OJO.der], ['izq', OJO.izq]]) {
    const sup = o.upper.map(v), inf = o.lower.map(v);
    const ancho = Math.hypot(x0[sup[0]] - x0[sup[8]], y0[sup[0]] - y0[sup[8]]);
    const alto = Math.hypot(x0[sup[4]] - x0[inf[4]], y0[sup[4]] - y0[inf[4]]);
    const uMin = Math.min(lu[sup[0]], lu[sup[8]]), uMax = Math.max(lu[sup[0]], lu[sup[8]]);
    // columnas de los anillos: interpolación por u entre columnas del contorno
    const colDe = (k) => {
      const u = lu[k]; const us = sup.map((s) => lu[s]);
      const asc = us[8] > us[0];
      for (let c = 0; c < 8; c++) {
        const a = us[c], b = us[c + 1];
        if ((asc && u >= a && u <= b) || (!asc && u <= a && u >= b)) return [c, (u - a) / ((b - a) || 1)];
      }
      return (asc ? u < us[0] : u > us[0]) ? [0, 0] : [7, 1];
    };
    const anillo = (lista, k) => lista.map(v).filter((x) => x >= 0).map((x) => [x, ...colDe(x), k]);
    const iris = o.iris.map(v).filter((x) => x >= 0);
    ojos[nombre] = {
      sup, inf, ancho, alto, uMin, uMax, iris, centroIris: v(o.iris[0]),
      anillosSup: [...anillo(o.upper1, 0.55), ...anillo(o.upper2, 0.2)],
      anillosInf: [...anillo(o.lower1, 0.45), ...anillo(o.lower2, 0.12)],
      supV0: Float32Array.from(sup.map((s) => lv[s])), infV0: Float32Array.from(inf.map((s) => lv[s])), us: Float32Array.from(sup.map((s) => lu[s])), ul: Float32Array.from(inf.map((s) => lu[s])),
      vS: new Float32Array(9), vI: new Float32Array(9),
      dSup: new Float32Array(9), dInf: new Float32Array(9),
    };
  }

  // --- cejas: parámetro t_b (0 dentro → 1 fuera) por punto
  const cejas = {};
  for (const [nombre, c] of [['der', CEJA.der], ['izq', CEJA.izq]]) {
    const pts = [...c.sup, ...c.inf].map(v).filter((x) => x >= 0);
    const uIn = lu[v(c.sup[0])], uOut = lu[v(c.sup[c.sup.length - 1])];
    cejas[nombre] = pts.map((k) => [k, c01((lu[k] - uIn) / ((uOut - uIn) || 1))]);
  }
  const todasCejas = [...cejas.der, ...cejas.izq].map(([k]) => k);

  // --- labios por columnas
  const nc = LABIOS.intSup.length - 1;
  const cols = [];
  for (let c = 0; c <= nc; c++) cols.push({ c, s: c / nc, prof: Math.sin(Math.PI * c / nc), es: v(LABIOS.extSup[c]), ei: v(LABIOS.extInf[c]), is: v(LABIOS.intSup[c]), ii: v(LABIOS.intInf[c]) });
  const labios = [...new Set(cols.flatMap((c) => [c.es, c.ei, c.is, c.ii]).filter((x) => x >= 0))];
  const MW = F.anchoBoca, FW = F.anchoCara, FH = F.altoCara, IOD = F.iod;
  const uBoca = (lu[v(61)] + lu[v(291)]) / 2;
  // signo lateral de cada columna en u (comisura 61 = lado de u negativo si la imagen no está espejada)
  const signoDer = Math.sign(lu[v(61)] - uBoca) || -1;

  const enOjos = new Set([...Object.values(ojos).flatMap((o) => [...o.sup, ...o.inf, ...o.iris])]);
  const setLabios = new Set(labios), setCejas = new Set(todasCejas);

  // campo de mandíbula
  const wJaw = new Float32Array(N);
  for (const k of rostro) {
    if (setLabios.has(k) || enOjos.has(k)) continue;
    const r = (lv[k] - F.yBoca) / Math.max(1, F.yMenton - F.yBoca);
    if (r <= 0) continue;
    const wy = smooth(c01(r * 3));
    const wx = Math.pow(c01(1 - ((lu[k] - uBoca) / (0.55 * FW)) ** 2), 0.6);
    wJaw[k] = wy * wx;
  }
  for (const col of cols) {
    const esquina = col.c === 0 || col.c === nc;
    for (const k of [col.ei, col.ii]) if (k >= 0) wJaw[k] = esquina ? 0.3 : 0.35 + 0.65 * Math.pow(col.prof, 0.8);
    for (const k of [col.es, col.is]) if (k >= 0 && esquina) wJaw[k] = 0.3;
  }

  // arrastre de piel alrededor de la boca, de la frente con las cejas
  const pielBoca = rostro.filter((k) => !setLabios.has(k) && !enOjos.has(k) && !setCejas.has(k));
  const arrBoca = prepararArrastre(x0, y0, labios, pielBoca, 0.24 * MW, 0.7);
  const anillosOjo = new Set(Object.values(ojos).flatMap((o) => [...o.anillosSup, ...o.anillosInf].map((a) => a[0])));
  const anillosInf = new Set(Object.values(ojos).flatMap((o) => o.anillosInf.map((a) => a[0])));
  const pielFrente = rostro.filter((k) => !setCejas.has(k) && !enOjos.has(k) && !setLabios.has(k) && !anillosInf.has(k) && lv[k] < F.yOjos - 0.06 * IOD);
  const arrCeja = prepararArrastre(x0, y0, todasCejas, pielFrente, 0.22 * IOD, 0.8);
  const inferiorLabio = cols.flatMap((c) => [c.ei, c.ii]).filter((x) => x >= 0);
  const arrLabioInf = prepararArrastre(x0, y0, inferiorLabio, pielBoca.filter((k) => lv[k] > F.yBoca), 0.24 * MW, 0.7);

  // mejillas (sonrisa)
  const mejillas = MEJILLAS.map(v).filter((k) => k >= 0 && !setLabios.has(k)).map((k) => {
    const esq = Math.sign(lu[k] - uBoca) === signoDer ? v(61) : v(291);
    const d = Math.hypot(x0[k] - x0[esq], y0[k] - y0[esq]);
    return [k, Math.exp(-((d / (0.75 * MW)) ** 2)), Math.sign(lu[k] - uBoca)];
  });

  return {
    m, F, N, lu, lv, rostro, ojos, cejas, cols, nc, labios, signoDer, uBoca, MW, FW, FH, IOD,
    wJaw, arrBoca, arrCeja, arrLabioInf, mejillas, anillosOjo,
    dU: new Float32Array(N), dV: new Float32Array(N), // desplazamientos en el marco (u, v) del rostro
    lipU: new Float32Array(N), lipV: new Float32Array(N), cejaU: new Float32Array(N), cejaV: new Float32Array(N),
    out: new Float32Array(N * 2), zOut: new Float32Array(N),
    escalaZ: 0.7, // relieve usado en la rotación (<1: menos paralaje en la silueta, menos pliegues)
    pivote: { x: F.cx, y: F.cy + 0.25 * FH, z: F.zOvalo + 0.45 * FW },
  };
}

/** Coordenada v del contorno (tabla us/vs de 9 columnas) en la abscisa u, interpolada linealmente. */
function vEn(us, vs, u) {
  const asc = us[8] > us[0];
  if (asc ? u <= us[0] : u >= us[0]) return vs[0];
  for (let c = 0; c < 8; c++) {
    const a = us[c], b = us[c + 1];
    if (asc ? u <= b : u >= b) { const t = (u - a) / ((b - a) || 1); return vs[c] + t * (vs[c + 1] - vs[c]); }
  }
  return vs[8];
}

/**
 * Calcula las posiciones objetivo (x, y intercaladas, px) de todos los vértices para una pose.
 * @param {ReturnType<typeof crearRetargeting>} R
 * @param {Partial<typeof POSE_NEUTRA>} pose
 * @returns {Float32Array}  R.out (se reutiliza entre llamadas)
 */
export function aplicarPose(R, pose = {}) {
  const { m, F, N, lu, lv, ojos, cejas, cols, nc, MW, FW, FH, IOD, dU, dV, lipU, lipV, cejaU, cejaV, out } = R;
  const p = pose;
  const yaw = Math.max(-10, Math.min(10, +p.headYaw || 0)) * Math.PI / 180;
  const pitch = Math.max(-10, Math.min(10, +p.headPitch || 0)) * Math.PI / 180;
  const roll = Math.max(-10, Math.min(10, +p.headRoll || 0)) * Math.PI / 180;
  const hx = Math.max(-0.3, Math.min(0.3, +p.headX || 0)), hy = Math.max(-0.3, Math.min(0.3, +p.headY || 0));
  const breath = c01(+p.breath || 0);
  const blink = { izq: c01(+p.blinkL || 0), der: c01(+p.blinkR || 0) };
  const wide = c01(+p.eyeWide || 0), gx = c11(+p.gazeX || 0), gy = c11(+p.gazeY || 0);
  const bIn = c01(+p.browInnerUp || 0), bOut = { izq: c01(+p.browOuterUpL || 0), der: c01(+p.browOuterUpR || 0) }, bDown = c01(+p.browDown || 0);
  const smile = c01(+p.smile || 0), frown = c01(+p.frown || 0), mWide = c01(+p.mouthWide || 0), mRound = c01(+p.mouthRound || 0);
  const lc = c01(+p.lipsClosed || 0), uUp = c01(+p.upperLipUp || 0), lDown = c01(+p.lowerLipDown || 0);
  const jaw = c01(+p.jawOpen || 0) * (1 - 0.65 * lc);

  dU.fill(0); dV.fill(0); lipU.fill(0); lipV.fill(0); cejaU.fill(0); cejaV.fill(0);

  // ---------- cejas
  if (bIn || bOut.izq || bOut.der || bDown) {
    for (const lado of ['der', 'izq']) {
      const haciaDentro = lado === 'der' ? 1 : -1; // en u: la ceja derecha (izq. de la imagen) va hacia +u para acercarse a la línea media
      for (const [k, t] of cejas[lado]) {
        let dv = 0, du = 0;
        dv -= bIn * 0.12 * IOD * Math.pow(1 - t, 1.2);
        dv -= bOut[lado] * 0.11 * IOD * Math.pow(t, 1.2);
        dv += bDown * 0.075 * IOD * (1 - 0.3 * t);
        du += bDown * 0.025 * IOD * (1 - t) * haciaDentro * (R.lu[k] < R.uBoca ? 1 : -1) * (lado === 'der' ? 1 : 1);
        cejaU[k] = du; cejaV[k] = dv; dU[k] += du; dV[k] += dv;
      }
    }
    aplicarArrastre(R.arrCeja, cejaU, cejaV, dU, dV, 1);
  }

  // ---------- boca
  const G = 0.38 * MW;
  // campo de mandíbula (incluye labio inferior)
  if (jaw > 0) {
    const dj = jaw * G * 0.9;
    const wJ = R.wJaw;
    for (const k of R.rostro) if (wJ[k]) dV[k] += dj * wJ[k];
  }
  // forma de labios
  if (smile || frown || mWide || mRound || uUp || lDown || jaw) {
    for (const col of cols) {
      const s = col.s, prof = col.prof, lado = s < 0.5 ? R.signoDer : s > 0.5 ? -R.signoDer : 0;
      const lin = Math.abs(2 * s - 1), kEsq = 1 - (1 - lin) ** 2; // casi constante cerca de la comisura: sin cizalla en los triángulos finos
      const baseU = smile * kEsq * 0.06 * MW * lado - frown * kEsq * 0.02 * MW * lado + mWide * lin * 0.09 * MW * lado - mRound * lin * 0.17 * MW * lado - jaw * 0.035 * MW * kEsq * lado;
      const baseV = -smile * kEsq * 0.075 * MW + frown * kEsq * kEsq * 0.1 * MW; // frown: comisuras hacia abajo (preocupación)
      const pr6 = Math.pow(prof, 0.6);
      const add = (k, du, dv) => { if (k >= 0) { lipU[k] = baseU + du; lipV[k] = baseV + dv; } };
      add(col.es, 0, mWide * 0.015 * MW * prof - mRound * 0.04 * MW * prof - uUp * 0.06 * MW * pr6 - jaw * 0.01 * MW * prof);
      add(col.is, 0, -mRound * 0.012 * MW * prof - uUp * 0.09 * MW * pr6 - jaw * 0.025 * G * prof);
      add(col.ii, 0, mRound * 0.012 * MW * prof + lDown * 0.09 * MW * pr6 + mRound * jaw * 0.12 * G * (Math.pow(prof, 0.35) - prof));
      add(col.ei, 0, -mWide * 0.015 * MW * prof + mRound * 0.04 * MW * prof + lDown * 0.065 * MW * pr6 + mRound * jaw * 0.1 * G * (Math.pow(prof, 0.35) - prof));
    }
    for (const k of R.labios) { dU[k] += lipU[k]; dV[k] += lipV[k]; }
    aplicarArrastre(R.arrBoca, lipU, lipV, dU, dV, 1);
  }
  // mejillas con la sonrisa
  if (smile) {
    for (const [k, w, sg] of R.mejillas) { dV[k] -= smile * 0.045 * MW * w; dU[k] += smile * 0.015 * MW * w * sg; }
  }
  // labios cerrados (M/B/P): al final, sobre la posición ya deformada
  if (lc > 0) {
    lipU.fill(0); lipV.fill(0);
    for (let c = 1; c < nc; c++) {
      const col = cols[c];
      if (col.is < 0 || col.ii < 0) continue;
      const pu = lv[col.is] + dV[col.is], pl = lv[col.ii] + dV[col.ii];
      const qu = lu[col.is] + dU[col.is], ql = lu[col.ii] + dU[col.ii];
      const midV = pu + 0.45 * (pl - pu), midU = qu + 0.5 * (ql - qu);
      const dUv = lc * (midV - pu), dLv = lc * (midV - pl), dUu = lc * (midU - qu), dLu = lc * (midU - ql);
      dV[col.is] += dUv; dU[col.is] += dUu; dV[col.ii] += dLv; dU[col.ii] += dLu;
      if (col.es >= 0) { dV[col.es] += 0.85 * dUv + lc * 0.01 * MW * col.prof; dU[col.es] += 0.85 * dUu; }
      if (col.ei >= 0) { dV[col.ei] += 0.8 * dLv - lc * 0.01 * MW * col.prof; dU[col.ei] += 0.8 * dLu; lipU[col.ei] = 0.8 * dLu; lipV[col.ei] = 0.8 * dLv; }
      lipV[col.ii] = dLv; lipU[col.ii] = dLu;
    }
    aplicarArrastre(R.arrLabioInf, lipU, lipV, dU, dV, 0.6);
  }

  // ---------- ojos (párpados, anillos, iris)
  const gxPx = { der: 0, izq: 0 }, gyPx = { der: 0, izq: 0 };
  for (const lado of ['der', 'izq']) {
    const o = ojos[lado], b = blink[lado], He = o.alto, Ew = o.ancho;
    gxPx[lado] = gx * 0.2 * Ew; gyPx[lado] = gy * 0.1 * Ew;
    o.dSup.fill(0); o.dInf.fill(0);
    if (!(b || wide || gy || smile)) continue;
    // 1) contornos ajustados (apertura, mirada vertical, sonrisa) antes del parpadeo
    const vS = o.vS, vI = o.vI;
    for (let c = 0; c < 9; c++) {
      const prof = Math.sin(Math.PI * c / 8), ks = o.sup[c], ki = o.inf[c];
      vS[c] = lv[ks] + dV[ks] - wide * 0.3 * He * prof + 0.45 * gyPx[lado] * prof;
      vI[c] = lv[ki] + dV[ki] + wide * 0.08 * He * prof + 0.2 * gyPx[lado] * prof - smile * 0.18 * He * prof;
    }
    // 2) parpadeo: ambos contornos van a la MISMA línea de cierre M(u) = L(u) + 0,3·(U(u) − L(u)), evaluada en la
    //    abscisa de cada punto (los puntos de arriba y abajo no están alineados en u: así no queda una rendija)
    for (let c = 1; c < 8; c++) {
      const ks = o.sup[c], ki = o.inf[c];
      const us = o.us[c], ul = o.ul[c];
      const Ls = vEn(o.ul, vI, us), Ui = vEn(o.us, vS, ul);
      let ns = vS[c], ni = vI[c];
      const Ms = Ls + 0.3 * (ns - Ls), Mi = ni + 0.3 * (Ui - ni);
      ns += b * (Ms - ns); ni += b * (Mi - ni);
      if (ni < ns) { const mid = (ns + ni) / 2; ns = mid; ni = mid; }
      o.dSup[c] = ns - (lv[ks] + dV[ks]); o.dInf[c] = ni - (lv[ki] + dV[ki]);
      dV[ks] += o.dSup[c]; dV[ki] += o.dInf[c];
    }
    for (const [k, c, t, w] of o.anillosSup) dV[k] += w * (o.dSup[c] + t * (o.dSup[Math.min(8, c + 1)] - o.dSup[c]));
    for (const [k, c, t, w] of o.anillosInf) dV[k] += w * (o.dInf[c] + t * (o.dInf[Math.min(8, c + 1)] - o.dInf[c]));
  }
  // iris: se traslada y conserva su fracción vertical entre los párpados deformados
  for (const lado of ['der', 'izq']) {
    const o = ojos[lado];
    if (!o.iris.length) continue;
    const vsDef = new Float32Array(9), viDef = new Float32Array(9);
    for (let c = 0; c < 9; c++) { vsDef[c] = lv[o.sup[c]] + dV[o.sup[c]]; viDef[c] = lv[o.inf[c]] + dV[o.inf[c]]; }
    const Ew = o.ancho;
    for (const k of o.iris) {
      const centro = k === o.centroIris;
      const margen = centro ? 0.3 * Ew : 0.06 * Ew;
      let u = lu[k] + gxPx[lado];
      u = Math.max(o.uMin + margen, Math.min(o.uMax - margen, u));
      const vPre = lv[k] + gyPx[lado];
      const s0 = vEn(o.us, o.supV0, u), i0 = vEn(o.us, o.infV0, u);
      let t = (vPre - s0) / ((i0 - s0) || 1);
      t = Math.max(0.15, Math.min(0.85, t));
      const s1 = vEn(o.us, vsDef, u), i1 = vEn(o.us, viDef, u);
      const vNew = s1 + t * (i1 - s1);
      dU[k] = u - lu[k]; dV[k] = vNew - lv[k];
    }
  }

  // ---------- composición: marco local → imagen, respiración, traslación y rotación 3D
  const { ux, uy, vx, vy } = F;
  const cy_ = Math.cos(yaw), sy_ = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
  const P = R.pivote;
  const tx = hx * FW, ty = hy * FW, by = -breath * 0.012 * FH;
  const { x0, y0, z0, pesoCabeza, pesoRespiracion, pesoMandibula, clase } = m;
  const dj = jaw * G * 0.9;
  const zk = R.escalaZ, zOut = R.zOut;
  for (let k = 0; k < N; k++) {
    let x = x0[k] + dU[k] * ux + dV[k] * vx;
    let y = y0[k] + dU[k] * uy + dV[k] * vy;
    let z = P.z + (z0[k] - P.z) * zk;
    if (clase[k] !== CLASE.ROSTRO) { const pm = pesoMandibula[k] * dj; x += pm * vx; y += pm * vy; }
    // rotación: pitch (eje x), yaw (eje y), roll (eje z), alrededor del pivote
    let X = x - P.x, Y = y - P.y, Z = z - P.z;
    let Y1 = Y * cp - Z * sp, Z1 = Y * sp + Z * cp; Y = Y1; Z = Z1;
    let X1 = X * cy_ - Z * sy_; Z1 = X * sy_ + Z * cy_; X = X1; Z = Z1;
    X1 = X * cr - Y * sr; Y1 = X * sr + Y * cr; X = X1; Y = Y1;
    const rx = X + P.x - x, ry = Y + P.y - y;
    zOut[k] = Z;
    const w = pesoCabeza[k], wr = pesoRespiracion[k];
    out[k * 2] = x + w * (rx + tx);
    out[k * 2 + 1] = y + w * (ry + ty) + wr * by;
  }
  return out;
}
