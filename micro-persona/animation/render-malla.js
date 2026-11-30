// Malla del retrato para la deformación afín por triángulos (piecewise affine warp).
//
// Vértices: un subconjunto de los 478 landmarks de MediaPipe (contornos de ojos, párpados, cejas, labios,
// nariz, mejillas, mandíbula, frente + relleno uniforme) + anclas: tres anillos fuera del
// óvalo facial (cabello, orejas, cuello) que siguen a la cabeza con peso decreciente, y el borde de la
// imagen, fijo. Triangulación de Delaunay (delaunator, ISC) calculada sobre una disposición «abierta»
// (labios y párpados separados unos píxeles) para que la boca y los ojos queden como tiras entre sus dos
// contornos; luego se recuperan por giros de arista los contornos que falten (restricciones).
//
// Tipos de triángulo:
//   PIEL — textura de la fuente deformada (afín por triángulo, muestreo bilineal).
//   OJO  — abertura del ojo: textura sin iris (esclerótica rellenada) + disco del iris compuesto en la posición
//          de la mirada; en el parpadeo se colapsa y la piel del párpado la cubre (sin ojos duplicados).
// Los centros de iris son vértices extra sin triángulos (los mueve el retargeting; los usa el rasterizador).
//   BOCA — interior de la boca entre los contornos internos de los labios: NO se texturiza; se pinta como
//          cavidad oscura con banda de dientes superiores (render-raster.js). Nunca se estira el labio.
//
// Es geometría pura (sin DOM): se usa en el worker de render y en las pruebas de Node.

import '../vendor/delaunator/delaunator.min.js'; // UMD → globalThis.Delaunator
import { OJO, LABIOS, CEJA, OVALO, NARIZ, PERIBUCAL, MEJILLAS, FRENTE, N_MALLA, MENTON, FRENTE_ALTA, LADO_DER, LADO_IZQ } from './geometria-indices.js';

export const TIPO = { PIEL: 0, OJO: 1, BOCA: 2 };
export const CLASE = { ROSTRO: 0, ANILLO_A: 1, ANILLO_B: 2, ANILLO_C: 3, BORDE: 4 };

const uniq = (a) => [...new Set(a)];

function dentroPoligono(x, y, poly) {
  let dentro = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const xi = poly[i], yi = poly[i + 1], xj = poly[j], yj = poly[j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) dentro = !dentro;
  }
  return dentro;
}
const orient = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

/** Marco local del rostro: centro de ojos, ejes (ux a lo largo de la línea de ojos, uy perpendicular hacia abajo), medidas. */
export function marcoRostro(P, W, H) {
  const pt = (i) => [P[i * 3], P[i * 3 + 1]];
  const cOjo = (o) => { let x = 0, y = 0; for (const i of [...o.upper, ...o.lower]) { x += P[i * 3]; y += P[i * 3 + 1]; } const n = o.upper.length + o.lower.length; return [x / n, y / n]; };
  const od = cOjo(OJO.der), oi = cOjo(OJO.izq);
  let ux = oi[0] - od[0], uy = oi[1] - od[1];
  const iod = Math.hypot(ux, uy); ux /= iod; uy /= iod;
  const vx = -uy, vy = ux; // perpendicular «hacia abajo» del rostro (ux→derecha de la imagen ⇒ v→abajo)
  const d = (a, b) => Math.hypot(P[a * 3] - P[b * 3], P[a * 3 + 1] - P[b * 3 + 1]);
  let cx = 0, cy = 0, zo = 0;
  for (const i of OVALO) { cx += P[i * 3]; cy += P[i * 3 + 1]; zo += P[i * 3 + 2]; }
  cx /= OVALO.length; cy /= OVALO.length; zo /= OVALO.length;
  const anchoBoca = d(LABIOS.comisuras[0], LABIOS.comisuras[1]);
  const anchoCara = d(LADO_DER, LADO_IZQ), altoCara = d(FRENTE_ALTA, MENTON);
  // local(x,y) → coordenadas (a lo largo de ux, a lo largo de v) relativas a (cx,cy)
  const local = (x, y) => [(x - cx) * ux + (y - cy) * uy, (x - cx) * vx + (y - cy) * vy];
  const [, yBoca] = local((P[61 * 3] + P[291 * 3]) / 2, (P[61 * 3 + 1] + P[291 * 3 + 1]) / 2);
  const [, yMenton] = local(...pt(MENTON));
  const [, yOjos] = local((od[0] + oi[0]) / 2, (od[1] + oi[1]) / 2);
  return { W, H, cx, cy, zOvalo: zo, ux, uy, vx, vy, iod, anchoBoca, anchoCara, altoCara, ojoDer: od, ojoIzq: oi, yBoca, yMenton, yOjos, local };
}

/** Recupera la arista (a,b) por giros (Sloan 1993). tris: array de [i,j,k]; X,Y: coords. Devuelve true si existe al final. */
function recuperarArista(tris, a, b, X, Y) {
  const clave = (p, q) => (p < q ? p * 65536 + q : q * 65536 + p);
  for (let iter = 0; iter < 200; iter++) {
    const aristas = new Map();
    for (let t = 0; t < tris.length; t++) {
      const T = tris[t];
      for (let e = 0; e < 3; e++) {
        const k = clave(T[e], T[(e + 1) % 3]);
        const l = aristas.get(k); if (l) l.push(t); else aristas.set(k, [t]);
      }
    }
    if (aristas.has(clave(a, b))) return true;
    let giro = false;
    for (const [k, ts] of aristas) {
      if (ts.length !== 2) continue;
      const p = Math.floor(k / 65536), q = k % 65536;
      if (p === a || p === b || q === a || q === b) continue;
      // ¿la arista pq corta el segmento ab?
      const o1 = orient(X[a], Y[a], X[b], Y[b], X[p], Y[p]), o2 = orient(X[a], Y[a], X[b], Y[b], X[q], Y[q]);
      const o3 = orient(X[p], Y[p], X[q], Y[q], X[a], Y[a]), o4 = orient(X[p], Y[p], X[q], Y[q], X[b], Y[b]);
      if (!(o1 * o2 < 0 && o3 * o4 < 0)) continue;
      const T1 = tris[ts[0]], T2 = tris[ts[1]];
      const r = T1.find((v) => v !== p && v !== q), s = T2.find((v) => v !== p && v !== q);
      // cuadrilátero convexo p r q s: r y s a lados opuestos de pq, y p, q a lados opuestos de rs
      const c1 = orient(X[r], Y[r], X[s], Y[s], X[p], Y[p]), c2 = orient(X[r], Y[r], X[s], Y[s], X[q], Y[q]);
      if (!(c1 * c2 < 0)) continue;
      // conservar orientación antihoraria (como delaunator: orient > 0 en coords de pantalla = horario; se normaliza luego)
      tris[ts[0]] = [r, s, p]; tris[ts[1]] = [s, r, q];
      giro = true; break;
    }
    if (!giro) return false;
  }
  return false;
}

/**
 * Construye la malla a partir de la geometría (leerGeometria/extraerGeometria) para un lienzo de W×H px.
 * @param {{landmarks: Float32Array, width:number, height:number}} geo
 * @param {number} W
 * @param {number} [H=W]
 */
export function construirMalla(geo, W, H = W) {
  const L = geo.landmarks;
  const P = new Float64Array(478 * 3);
  for (let i = 0; i < 478; i++) { P[i * 3] = L[i * 3] * W; P[i * 3 + 1] = L[i * 3 + 1] * H; P[i * 3 + 2] = L[i * 3 + 2] * W; }
  const F = marcoRostro(P, W, H);

  // --- subconjunto de landmarks
  const ojos = [OJO.der, OJO.izq];
  const req = uniq([
    ...OVALO, ...NARIZ, ...PERIBUCAL, ...MEJILLAS, ...FRENTE,
    ...LABIOS.extSup, ...LABIOS.extInf, ...LABIOS.intSup, ...LABIOS.intInf,
    ...CEJA.der.sup, ...CEJA.der.inf, ...CEJA.izq.sup, ...CEJA.izq.inf,
    ...ojos.flatMap((o) => [...o.upper, ...o.lower, ...o.upper1, ...o.upper2, ...o.lower1, ...o.lower2]),
  ]);
  // iris: NO se triangula. Su centro es un vértice extra (sin triángulos) que el retargeting mueve con la
  // mirada; el rasterizador compone el disco del iris en esa posición, recortado por la abertura del ojo.
  const irisInfo = ojos.map((o) => {
    const c = o.iris[0];
    let r = 0; for (const i of o.iris.slice(1)) r += Math.hypot(P[i * 3] - P[c * 3], P[i * 3 + 1] - P[c * 3 + 1]);
    return { landmark: c, r: r / 4, poly: [...o.upper, ...[...o.lower].reverse().slice(1, -1)].flatMap((i) => [P[i * 3], P[i * 3 + 1]]) };
  });
  const elegidos = [...req];
  const dmin = 0.05 * F.anchoCara;
  for (let i = 0; i < N_MALLA; i++) {
    if (elegidos.includes(i)) continue;
    let ok = true;
    for (const j of elegidos) { if (Math.hypot(P[i * 3] - P[j * 3], P[i * 3 + 1] - P[j * 3 + 1]) < dmin) { ok = false; break; } }
    if (ok) elegidos.push(i);
  }

  // --- vértices
  const X = [], Y = [], Z = [], clase = [], lm = [];
  const verticeDe = new Int16Array(478).fill(-1);
  for (const i of elegidos) { verticeDe[i] = X.length; X.push(P[i * 3]); Y.push(P[i * 3 + 1]); Z.push(P[i * 3 + 2]); clase.push(CLASE.ROSTRO); lm.push(i); }
  const minGap = 0.028 * Math.max(W, H);
  const lejos = (x, y) => { for (let k = 0; k < X.length; k++) if (Math.hypot(X[k] - x, Y[k] - y) < minGap) return false; return true; };
  const anillos = [[CLASE.ANILLO_A, 1.2, 1], [CLASE.ANILLO_B, 1.5, 2], [CLASE.ANILLO_C, 1.9, 3]];
  for (const [cl, k, paso] of anillos) {
    for (let n = 0; n < OVALO.length; n += paso) {
      const i = OVALO[n];
      const x = F.cx + k * (P[i * 3] - F.cx), y = F.cy + k * (P[i * 3 + 1] - F.cy);
      if (x < 2 || y < 2 || x > W - 2 || y > H - 2 || !lejos(x, y)) continue;
      X.push(x); Y.push(y); Z.push(F.zOvalo); clase.push(cl); lm.push(-1);
    }
  }
  const nb = 8;
  for (let k = 0; k < nb; k++) {
    for (const [x, y] of [[k * W / nb, 0], [W, k * H / nb], [W - k * W / nb, H], [0, H - k * H / nb]]) { X.push(x); Y.push(y); Z.push(F.zOvalo); clase.push(CLASE.BORDE); lm.push(-1); }
  }
  let N = X.length;

  // --- disposición abierta para triangular: separa labios internos y párpados que casi se tocan
  const OX = Float64Array.from(X), OY = Float64Array.from(Y);
  const separar = (sup, inf, gapMin) => {
    const n = sup.length - 1;
    for (let c = 1; c < n; c++) {
      const a = verticeDe[sup[c]], b = verticeDe[inf[c]];
      if (a < 0 || b < 0) continue;
      const prof = Math.sin(Math.PI * c / n);
      const gap = (OX[b] - OX[a]) * F.vx + (OY[b] - OY[a]) * F.vy; // positivo si el inferior está debajo
      const meta = gapMin * Math.max(0.35, prof);
      if (gap < meta) { const dlt = (meta - gap) / 2; OX[a] -= F.vx * dlt; OY[a] -= F.vy * dlt; OX[b] += F.vx * dlt; OY[b] += F.vy * dlt; }
    }
  };
  separar(LABIOS.intSup, LABIOS.intInf, 0.07 * F.anchoBoca);
  for (const o of ojos) separar(o.upper, o.lower, 0.1 * Math.hypot(P[o.exterior * 3] - P[o.interior * 3], P[o.exterior * 3 + 1] - P[o.interior * 3 + 1]));

  const coords = new Float64Array(N * 2);
  for (let k = 0; k < N; k++) { coords[k * 2] = OX[k]; coords[k * 2 + 1] = OY[k]; }
  const D = new globalThis.Delaunator(coords);
  let tris = [];
  for (let t = 0; t < D.triangles.length; t += 3) tris.push([D.triangles[t], D.triangles[t + 1], D.triangles[t + 2]]);

  // --- restricciones: contornos de labios y ojos como aristas
  const restricciones = [];
  const cadena = (lista) => { for (let c = 0; c + 1 < lista.length; c++) { const a = verticeDe[lista[c]], b = verticeDe[lista[c + 1]]; if (a >= 0 && b >= 0) restricciones.push([a, b]); } };
  cadena(LABIOS.intSup); cadena(LABIOS.intInf); cadena(LABIOS.extSup); cadena(LABIOS.extInf);
  for (const o of ojos) { cadena(o.upper); cadena(o.lower); }
  let recuperadas = 0, fallidas = 0;
  {
    const clave = (p, q) => (p < q ? p * 65536 + q : q * 65536 + p);
    const existentes = new Set();
    for (const T of tris) for (let e = 0; e < 3; e++) existentes.add(clave(T[e], T[(e + 1) % 3]));
    for (const [a, b] of restricciones) {
      if (existentes.has(clave(a, b))) continue;
      if (recuperarArista(tris, a, b, OX, OY)) recuperadas++; else fallidas++;
      existentes.clear(); for (const T of tris) for (let e = 0; e < 3; e++) existentes.add(clave(T[e], T[(e + 1) % 3]));
    }
  }

  // --- clasificar triángulos
  const polyDe = (sup, inf) => [...sup, ...[...inf].reverse().slice(1, -1)].map((i) => verticeDe[i]).filter((v) => v >= 0).flatMap((v) => [OX[v], OY[v]]);
  const polyBoca = polyDe(LABIOS.intSup, LABIOS.intInf);
  const setBoca = new Set([...LABIOS.intSup, ...LABIOS.intInf].map((i) => verticeDe[i]));
  const ojosInfo = ojos.map((o) => ({ poly: polyDe(o.upper, o.lower), set: new Set([...o.upper, ...o.lower, ...o.iris].map((i) => verticeDe[i]).filter((v) => v >= 0)) }));
  const T = tris.length;
  const indices = new Uint16Array(T * 3), tipo = new Uint8Array(T);
  for (let t = 0; t < T; t++) {
    let [a, b, c] = tris[t];
    // orientación uniforme (área positiva en la disposición abierta)
    if (orient(OX[a], OY[a], OX[b], OY[b], OX[c], OY[c]) < 0) [b, c] = [c, b];
    indices[t * 3] = a; indices[t * 3 + 1] = b; indices[t * 3 + 2] = c;
    const gx = (OX[a] + OX[b] + OX[c]) / 3, gy = (OY[a] + OY[b] + OY[c]) / 3;
    if (setBoca.has(a) && setBoca.has(b) && setBoca.has(c) && dentroPoligono(gx, gy, polyBoca)) tipo[t] = TIPO.BOCA;
    else if (ojosInfo.some((o) => o.set.has(a) && o.set.has(b) && o.set.has(c) && dentroPoligono(gx, gy, o.poly))) tipo[t] = TIPO.OJO;
    else tipo[t] = TIPO.PIEL;
  }

  // ojo de cada triángulo OJO (0 derecho, 1 izquierdo)
  const ojoDeTri = new Int8Array(T).fill(-1);
  for (let t = 0; t < T; t++) {
    if (tipo[t] !== TIPO.OJO) continue;
    const a = indices[t * 3];
    ojoDeTri[t] = ojosInfo[0].set.has(a) ? 0 : 1;
  }
  // vértices extra sin triángulos: centros de iris
  for (const ir of irisInfo) {
    const i = ir.landmark;
    ir.vertice = X.length; verticeDe[i] = X.length;
    X.push(P[i * 3]); Y.push(P[i * 3 + 1]); Z.push(P[i * 3 + 2]); clase.push(CLASE.ROSTRO); lm.push(i);
  }
  N = X.length;

  // --- atributos de la boca para pintar la cavidad: t (0 labio sup., 1 labio inf.), s (0..1 de comisura a comisura), columna
  const bocaT = new Float32Array(N).fill(0.5), bocaS = new Float32Array(N), bocaCol = new Int8Array(N).fill(-1);
  const nc = LABIOS.intSup.length - 1;
  LABIOS.intSup.forEach((i, c) => { const v = verticeDe[i]; if (v >= 0) { bocaT[v] = c === 0 || c === nc ? 0.5 : 0; bocaS[v] = c / nc; bocaCol[v] = c; } });
  LABIOS.intInf.forEach((i, c) => { const v = verticeDe[i]; if (v >= 0) { bocaT[v] = c === 0 || c === nc ? 0.5 : 1; bocaS[v] = c / nc; bocaCol[v] = c; } });

  // --- pesos de las anclas
  const pesoCabeza = new Float32Array(N), pesoMandibula = new Float32Array(N), pesoRespiracion = new Float32Array(N);
  const base = { [CLASE.ROSTRO]: [1, 1], [CLASE.ANILLO_A]: [0.7, 0.9], [CLASE.ANILLO_B]: [0.32, 0.6], [CLASE.ANILLO_C]: [0.1, 0.3], [CLASE.BORDE]: [0, 0] };
  for (let k = 0; k < N; k++) {
    const [ph, pr] = base[clase[k]];
    const [lx, ly] = F.local(X[k], Y[k]);
    let h = ph;
    if (clase[k] !== CLASE.ROSTRO && ly > F.yMenton * 0.9) h *= 0.55; // el cuello gira menos que el cabello
    pesoCabeza[k] = h; pesoRespiracion[k] = pr;
    // la mandíbula arrastra el cuello: anillos bajo la boca y, si el mentón está cerca, el borde inferior
    // (solo hacia fuera del lienzo, así la malla sigue cubriendo toda la imagen)
    if (clase[k] !== CLASE.ROSTRO && ly > F.yBoca) {
      const wy = Math.min(1, (ly - F.yBoca) / Math.max(1, F.yMenton - F.yBoca));
      const wx = Math.max(0, 1 - (lx / (0.75 * F.anchoCara)) ** 2);
      if (clase[k] === CLASE.BORDE) pesoMandibula[k] = Y[k] >= H - 0.5 ? 0.75 * wx : 0;
      else pesoMandibula[k] = { [CLASE.ANILLO_A]: 0.75, [CLASE.ANILLO_B]: 0.45, [CLASE.ANILLO_C]: 0.2 }[clase[k]] * Math.min(1, wy) * wx;
    }
  }

  // --- validación en la disposición real (reposo): triángulos de piel invertidos
  let invertidos = 0;
  for (let t = 0; t < T; t++) {
    if (tipo[t] !== TIPO.PIEL) continue;
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    if (orient(X[a], Y[a], X[b], Y[b], X[c], Y[c]) < -1e-6) invertidos++;
  }

  return {
    W, H, N, T, marco: F,
    x0: Float32Array.from(X), y0: Float32Array.from(Y), z0: Float32Array.from(Z),
    clase: Uint8Array.from(clase), lm: Int16Array.from(lm), verticeDe,
    indices, tipo, ojoDeTri, bocaT, bocaS, bocaCol, iris: irisInfo,
    pesoCabeza, pesoMandibula, pesoRespiracion,
    info: { vertices: N, triangulos: T, piel: tipo.filter((x) => x === TIPO.PIEL).length, ojo: tipo.filter((x) => x === TIPO.OJO).length, boca: tipo.filter((x) => x === TIPO.BOCA).length, landmarks: elegidos.length, restricciones: restricciones.length, recuperadas, fallidas, invertidosReposo: invertidos },
  };
}
