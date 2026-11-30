// Rasterizadores CPU de la deformación afín por triángulos. Sin WebGL/WebGPU.
//
// Método «pixel» (el elegido; ver benchmarks/resultados/render-bench.json): JS puro sobre Uint32Array.
//   Para cada triángulo destino activo se recorre su área por filas (centros de píxel; las aristas se evalúan
//   con sus extremos ordenados, así dos triángulos vecinos no dejan huecos ni dobles escrituras); cada píxel
//   se lleva a la fuente con la afín inversa del triángulo y se muestrea con interpolación bilineal (pesos
//   de 8 bits, dos canales por operación). Solo se toca el rectángulo sucio (unión de las cajas de los
//   triángulos que se movieron en este fotograma y en el anterior); el resto del lienzo se dibujó una vez.
//   • PIEL: textura del retrato.
//   • OJO: textura del retrato con el iris borrado (esclerótica interpolada) + disco del iris compuesto en
//     la posición que da la mirada; el disco queda recortado por la abertura (si los párpados se cierran,
//     desaparece con ella: no hay ojos duplicados). Es restauración selectiva, no un modelo neuronal.
//   • BOCA: no se texturiza (nunca se estira el labio): cavidad oscura, banda de dientes superiores y, muy
//     abierta, un tono de lengua; todo calculado con distancias a los contornos internos de los labios.
//
// Método «canvas2d» (comparación): por triángulo, clip + setTransform + drawImage en un contexto 2D de CPU
// (willReadFrequently). Deja costuras de antialias entre triángulos y la boca/iris son simplificados.

import { TIPO } from './render-malla.js';
import { LABIOS } from './geometria-indices.js';

const UMBRAL_MOV = 0.02; // px: por debajo, el vértice se considera quieto
const SPANS = new Int32Array(3 * 2048);

function dentroPoligono(x, y, poly) {
  let dentro = false;
  for (let i = 0, j = poly.length - 2; i < poly.length; j = i, i += 2) {
    const xi = poly[i], yi = poly[i + 1], xj = poly[j], yj = poly[j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) dentro = !dentro;
  }
  return dentro;
}
const rgb = (p) => [p & 255, (p >>> 8) & 255, (p >>> 16) & 255];
const pack = (r, g, b) => 0xff000000 | (Math.max(0, Math.min(255, b)) << 16) | (Math.max(0, Math.min(255, g)) << 8) | Math.max(0, Math.min(255, r));

/** Prepara por ojo: copia de la fuente con el iris borrado y el disco del iris completo (lo tapado por el párpado se rellena por simetría). */
function prepararOjos(m, src, W, H) {
  const srcOjo = src.slice();
  const discos = m.iris.map((ir) => {
    const cx = m.x0[ir.vertice], cy = m.y0[ir.vertice], r = ir.r, poly = ir.poly;
    const visible = (x, y) => x >= 0 && y >= 0 && x < W && y < H && dentroPoligono(x + 0.5, y + 0.5, poly);
    // 1) borrar el iris: por filas, interpolar entre la esclerótica a izquierda y derecha del disco
    const y0 = Math.max(0, Math.floor(cy - r - 2)), y1 = Math.min(H - 1, Math.ceil(cy + r + 2));
    for (let y = y0; y <= y1; y++) {
      const dy = y + 0.5 - cy, ancho = r + 1.5;
      if (Math.abs(dy) > ancho) continue;
      const hx = Math.sqrt(Math.max(0, ancho * ancho - dy * dy));
      const xa = Math.floor(cx - hx) - 1, xb = Math.ceil(cx + hx) + 1;
      const muestra = (x0, paso) => { for (let k = 0, x = x0; k < 6; k++, x += paso) if (visible(x, y)) return src[y * W + x]; return null; };
      let pa = muestra(xa, -1), pb = muestra(xb, 1);
      if (pa === null && pb === null) continue;
      if (pa === null) pa = pb; if (pb === null) pb = pa;
      const A = rgb(pa), B = rgb(pb);
      for (let x = xa + 1; x < xb; x++) {
        if (!visible(x, y)) continue;
        const t = (x - xa) / (xb - xa);
        srcOjo[y * W + x] = pack(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
      }
    }
    // 2) disco completo del iris (D×D) centrado en (cx, cy)
    const R = Math.ceil(r) + 2, D = 2 * R + 1;
    const disco = new Uint32Array(D * D), alfa = new Float32Array(D * D);
    let media = [0, 0, 0], nm = 0;
    for (let j = 0; j < D; j++) for (let i = 0; i < D; i++) {
      const x = Math.round(cx - R + i - 0.5), y = Math.round(cy - R + j - 0.5);
      if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) < r - 0.5 && visible(x, y)) { const q = rgb(src[y * W + x]); media[0] += q[0]; media[1] += q[1]; media[2] += q[2]; nm++; }
    }
    media = media.map((v) => v / Math.max(1, nm));
    for (let j = 0; j < D; j++) for (let i = 0; i < D; i++) {
      const dx = i - R, dy = j - R, dist = Math.hypot(dx, dy);
      alfa[j * D + i] = Math.max(0, Math.min(1, r + 0.5 - dist));
      if (alfa[j * D + i] <= 0) continue;
      const x = Math.round(cx + dx - 0.5), y = Math.round(cy + dy - 0.5);
      let p = null;
      if (visible(x, y)) p = src[y * W + x];
      else {
        const ym = Math.round(cy - dy - 0.5); // simetría vertical: lo que tapa un párpado lo deja ver el otro
        if (visible(x, ym)) { const q = rgb(src[ym * W + x]); p = pack(q[0] * 0.85, q[1] * 0.85, q[2] * 0.85); }
      }
      disco[j * D + i] = p ?? pack(media[0] * 0.8, media[1] * 0.8, media[2] * 0.8);
    }
    return { R, D, disco, alfa, r, sx: cx, sy: cy, vertice: ir.vertice };
  });
  return { srcOjo, discos };
}

/**
 * @param {ReturnType<import('./render-malla.js').construirMalla>} m
 * @param {ImageData} fuente  imagen del retrato a W×H
 */
export function crearRaster(m, fuente) {
  const W = m.W, H = m.H;
  if (fuente.width !== W || fuente.height !== H) throw new Error('La fuente no coincide con el tamaño de la malla');
  const src = new Uint32Array(W * H);
  src.set(new Uint32Array(fuente.data.buffer.slice(0)));
  const img = new ImageData(W, H);
  const out = new Uint32Array(img.data.buffer);
  out.set(src);
  const muestra = (x, y) => { let r = 0, g = 0, b = 0, n = 0; for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = Math.min(W - 1, Math.max(0, Math.round(x) + dx)), yy = Math.min(H - 1, Math.max(0, Math.round(y) + dy)); const q = rgb(src[yy * W + xx]); r += q[0]; g += q[1]; b += q[2]; n++; } return [r / n, g / n, b / n]; };
  const labio = [0, 0, 0]; let nl = 0;
  for (let c = 2; c <= 8; c++) {
    for (const [a, b] of [[LABIOS.extSup[c], LABIOS.intSup[c]], [LABIOS.extInf[c], LABIOS.intInf[c]]]) {
      const va = m.verticeDe[a], vb = m.verticeDe[b]; if (va < 0 || vb < 0) continue;
      const q = muestra((m.x0[va] + m.x0[vb]) / 2, (m.y0[va] + m.y0[vb]) / 2); labio[0] += q[0]; labio[1] += q[1]; labio[2] += q[2]; nl++;
    }
  }
  for (let i = 0; i < 3; i++) labio[i] /= Math.max(1, nl);
  let lum = 0, nlum = 0;
  for (const i of [205, 425, 50, 280, 4, 151]) { const v = m.verticeDe[i]; if (v < 0) continue; const q = muestra(m.x0[v], m.y0[v]); lum += 0.299 * q[0] + 0.587 * q[1] + 0.114 * q[2]; nlum++; }
  lum = nlum ? lum / nlum : 160;
  const luz = Math.max(0.55, Math.min(0.95, lum / 185));
  const { srcOjo, discos } = prepararOjos(m, src, W, H);
  const nc = LABIOS.intSup.length - 1;
  return {
    W, H, src, srcOjo, discos, img, out,
    sucio: null,
    movido: new Uint8Array(m.N),
    boca: { sup: LABIOS.intSup.map((i) => m.verticeDe[i]), inf: LABIOS.intInf.map((i) => m.verticeDe[i]), nc, tabU: new Float32Array(2048), tabL: new Float32Array(2048) },
    colores: {
      labio,
      borde: [labio[0] * 0.34, labio[1] * 0.22, labio[2] * 0.24], // labio en sombra: el antialias no dibuja una línea clara
      cavidad: [labio[0] * 0.17 + 8, labio[1] * 0.09 + 4, labio[2] * 0.1 + 5],
      lengua: [labio[0] * 0.6, labio[1] * 0.33, labio[2] * 0.36],
      dientes: [236 * luz, 228 * luz, 212 * luz],
    },
  };
}

function unirCaja(c, x0, y0, x1, y1) {
  if (!c) return [x0, y0, x1, y1];
  return [Math.min(c[0], x0), Math.min(c[1], y0), Math.max(c[2], x1), Math.max(c[3], y1)];
}

/** Marca vértices movidos y calcula la caja sucia; un ojo se activa también si se movió su iris. */
function activar(R, m, d) {
  const { W, H, movido } = R;
  const { x0, y0, indices, tipo, T, ojoDeTri } = m;
  let algun = false;
  for (let k = 0; k < m.N; k++) {
    const mv = Math.abs(d[k * 2] - x0[k]) > UMBRAL_MOV || Math.abs(d[k * 2 + 1] - y0[k]) > UMBRAL_MOV;
    movido[k] = mv ? 1 : 0; if (mv) algun = true;
  }
  const irisMov = R.discos.map((o) => movido[o.vertice]);
  const lista = R.lista || (R.lista = new Int32Array(T));
  let na = 0, caja = null, plegados = 0;
  if (algun) {
    for (let t = 0; t < T; t++) {
      const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
      if (!(movido[a] | movido[b] | movido[c]) && !(tipo[t] === TIPO.OJO && irisMov[ojoDeTri[t]])) continue;
      lista[na++] = t;
      const ax = d[a * 2], ay = d[a * 2 + 1], bx = d[b * 2], by = d[b * 2 + 1], cx = d[c * 2], cy = d[c * 2 + 1];
      if (tipo[t] === TIPO.PIEL && (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) < -0.5) plegados++;
      caja = unirCaja(caja, Math.min(ax, bx, cx, x0[a], x0[b], x0[c]), Math.min(ay, by, cy, y0[a], y0[b], y0[c]), Math.max(ax, bx, cx, x0[a], x0[b], x0[c]), Math.max(ay, by, cy, y0[a], y0[b], y0[c]));
    }
  }
  if (caja) caja = [Math.max(0, Math.floor(caja[0]) - 1), Math.max(0, Math.floor(caja[1]) - 1), Math.min(W, Math.ceil(caja[2]) + 2), Math.min(H, Math.ceil(caja[3]) + 2)];
  const total = caja && R.sucio ? unirCaja(R.sucio, ...caja) : (caja || R.sucio);
  return { lista, na, caja, total, plegados };
}

/**
 * Dibuja el fotograma en R.out para las posiciones destino `d` (x,y intercaladas). `z` (opcional): profundidad
 * por vértice tras la rotación, para pintar de lejos a cerca.
 * @returns {{rect: number[]|null, pixeles: number, activos: number, plegados: number}}  rect = [x, y, w, h] a volcar
 */
export function rasterizarPixel(R, m, d, z = null) {
  const { W, H, src, out } = R;
  const { x0, y0, indices, tipo } = m;
  const { lista, na, caja, total, plegados } = activar(R, m, d);
  if (!total) return { rect: null, pixeles: 0, activos: 0, plegados: 0 };
  for (let y = total[1]; y < total[3]; y++) { const o = y * W; out.set(src.subarray(o + total[0], o + total[2]), o + total[0]); }
  let pixeles = 0;
  if (caja) {
    const boca = prepararBoca(R, m, d);
    // orden del pintor: lejos → cerca; donde la rotación pliega la malla gana el más cercano (oclusión)
    let orden = lista.subarray(0, na);
    if (z) {
      const prof = R.prof || (R.prof = new Float32Array(m.T));
      for (let q = 0; q < na; q++) { const t = orden[q]; prof[t] = z[indices[t * 3]] + z[indices[t * 3 + 1]] + z[indices[t * 3 + 2]]; }
      orden = Array.from(orden).sort((p, q) => prof[q] - prof[p]);
    }
    for (let q = 0; q < na; q++) {
      const t = orden[q];
      const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
      if (tipo[t] === TIPO.BOCA) pixeles += triCavidad(out, W, H, d, a, b, c, boca, R.colores);
      else if (tipo[t] === TIPO.OJO) pixeles += triTextura(out, R.srcOjo, W, H, d, x0, y0, a, b, c, R.discos[m.ojoDeTri[t]], d);
      else pixeles += triTextura(out, src, W, H, d, x0, y0, a, b, c, null, null);
    }
  }
  R.sucio = caja;
  return { rect: [total[0], total[1], total[2] - total[0], total[3] - total[1]], pixeles, activos: na, plegados };
}

/**
 * Filas de un triángulo destino → SPANS [y, xIni, xFin) ×n. El píxel (x,y) entra si su centro (x+½, y+½) está
 * en [izq, der) de la fila; las aristas se evalúan con sus extremos ordenados (y, luego x), así dos triángulos
 * vecinos obtienen exactamente el mismo corte.
 */
function spans(ax, ay, bx, by, cx, cy, W, H) {
  let x0 = ax, y0 = ay, x1 = bx, y1 = by, x2 = cx, y2 = cy, t;
  if (y1 < y0 || (y1 === y0 && x1 < x0)) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; }
  if (y2 < y1 || (y2 === y1 && x2 < x1)) { t = x1; x1 = x2; x2 = t; t = y1; y1 = y2; y2 = t; }
  if (y1 < y0 || (y1 === y0 && x1 < x0)) { t = x0; x0 = x1; x1 = t; t = y0; y0 = y1; y1 = t; }
  if (y2 - y0 < 1e-9) return 0;
  const yIni = Math.max(0, Math.ceil(y0 - 0.5)), yFin = Math.min(H, Math.ceil(y2 - 0.5));
  const kL = (x2 - x0) / (y2 - y0), kA = y1 - y0 > 1e-9 ? (x1 - x0) / (y1 - y0) : 0, kB = y2 - y1 > 1e-9 ? (x2 - x1) / (y2 - y1) : 0;
  let n = 0;
  for (let y = yIni; y < yFin && n < 2047; y++) {
    const yc = y + 0.5;
    const xl = x0 + (yc - y0) * kL;
    const xs = yc < y1 ? x0 + (yc - y0) * kA : x1 + (yc - y1) * kB;
    let xi = Math.ceil((xl < xs ? xl : xs) - 0.5), xf = Math.ceil((xl < xs ? xs : xl) - 0.5);
    if (xi < 0) xi = 0; if (xf > W) xf = W;
    if (xf > xi) { SPANS[n * 3] = y; SPANS[n * 3 + 1] = xi; SPANS[n * 3 + 2] = xf; n++; }
  }
  return n;
}

function triTextura(out, src, W, H, d, x0, y0, a, b, c, disco, dd) {
  const ax = d[a * 2], ay = d[a * 2 + 1], bx = d[b * 2], by = d[b * 2 + 1], cx = d[c * 2], cy = d[c * 2 + 1];
  const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
  if (Math.abs(det) < 1e-9) return 0;
  const sax = x0[a], say = y0[a], sbx = x0[b], sby = y0[b], scx = x0[c], scy = y0[c];
  const i11 = (cy - ay) / det, i12 = -(cx - ax) / det, i21 = -(by - ay) / det, i22 = (bx - ax) / det;
  const du1 = sbx - sax, du2 = scx - sax, dv1 = sby - say, dv2 = scy - say;
  const mA = du1 * i11 + du2 * i21, mB = du1 * i12 + du2 * i22; // u = mA·(x−ax) + mB·(y−ay) + sax
  const mC = dv1 * i11 + dv2 * i21, mD = dv1 * i12 + dv2 * i22;
  const umax = W - 1.001, vmax = H - 1.001;
  const ns = spans(ax, ay, bx, by, cx, cy, W, H);
  let px = 0;
  for (let q = 0; q < ns; q++) {
    const y = SPANS[q * 3], xi = SPANS[q * 3 + 1], xf = SPANS[q * 3 + 2];
    const yc = y + 0.5;
    let u = mA * (xi + 0.5 - ax) + mB * (yc - ay) + sax - 0.5;
    let v = mC * (xi + 0.5 - ax) + mD * (yc - ay) + say - 0.5;
    let o = y * W + xi;
    for (let x = xi; x < xf; x++, o++, u += mA, v += mC) {
      const fu = u < 0 ? 0 : u > umax ? umax : u, fv = v < 0 ? 0 : v > vmax ? vmax : v;
      const iu = fu | 0, iv = fv | 0;
      const wu = ((fu - iu) * 256) | 0, wv = ((fv - iv) * 256) | 0;
      const w11 = (wu * wv) >> 8, w10 = wu - w11, w01 = wv - w11, w00 = 256 - wu - wv + w11;
      const p = iv * W + iu;
      const p00 = src[p], p10 = src[p + 1], p01 = src[p + W], p11 = src[p + W + 1];
      const rb = (((p00 & 0xff00ff) * w00 + (p10 & 0xff00ff) * w10 + (p01 & 0xff00ff) * w01 + (p11 & 0xff00ff) * w11) >>> 8) & 0xff00ff;
      const ga = (((p00 >>> 8) & 0xff00ff) * w00 + ((p10 >>> 8) & 0xff00ff) * w10 + ((p01 >>> 8) & 0xff00ff) * w01 + ((p11 >>> 8) & 0xff00ff) * w11) & 0xff00ff00;
      out[o] = rb | ga;
    }
    px += xf - xi;
  }
  if (disco) componerIris(out, W, H, disco, dd[disco.vertice * 2], dd[disco.vertice * 2 + 1], ax, ay, bx, by, cx, cy, ns);
  return px;
}

/** Compone el disco del iris (centrado en tx,ty) sobre los píxeles del triángulo de ojo recién pintado (SPANS). */
function componerIris(out, W, H, o, tx, ty, ax, ay, bx, by, cx, cy, ns) {
  const { R, D, disco, alfa } = o;
  const r2 = (R + 1) * (R + 1);
  for (let q = 0; q < ns; q++) {
    const y = SPANS[q * 3], xi = SPANS[q * 3 + 1], xf = SPANS[q * 3 + 2];
    const dy = y + 0.5 - ty;
    if (dy * dy > r2) continue;
    for (let x = xi; x < xf; x++) {
      const dx = x + 0.5 - tx;
      if (dx * dx + dy * dy > r2) continue;
      // muestreo bilineal del disco
      const fu = dx + R, fv = dy + R;
      const iu = Math.floor(fu), iv = Math.floor(fv);
      if (iu < 0 || iv < 0 || iu >= D - 1 || iv >= D - 1) continue;
      const tu = fu - iu, tv = fv - iv, k = iv * D + iu;
      const a = alfa[k] * (1 - tu) * (1 - tv) + alfa[k + 1] * tu * (1 - tv) + alfa[k + D] * (1 - tu) * tv + alfa[k + D + 1] * tu * tv;
      if (a <= 0.003) continue;
      const p00 = disco[k], p10 = disco[k + 1], p01 = disco[k + D], p11 = disco[k + D + 1];
      const w00 = (1 - tu) * (1 - tv), w10 = tu * (1 - tv), w01 = (1 - tu) * tv, w11 = tu * tv;
      const r = (p00 & 255) * w00 + (p10 & 255) * w10 + (p01 & 255) * w01 + (p11 & 255) * w11;
      const g = ((p00 >>> 8) & 255) * w00 + ((p10 >>> 8) & 255) * w10 + ((p01 >>> 8) & 255) * w01 + ((p11 >>> 8) & 255) * w11;
      const b = ((p00 >>> 16) & 255) * w00 + ((p10 >>> 16) & 255) * w10 + ((p01 >>> 16) & 255) * w01 + ((p11 >>> 16) & 255) * w11;
      const idx = y * W + x, base = out[idx];
      const br = base & 255, bg = (base >>> 8) & 255, bb = (base >>> 16) & 255;
      out[idx] = 0xff000000 | ((bb + (b - bb) * a) << 16) | ((bg + (g - bg) * a) << 8) | (br + (r - br) * a);
    }
  }
}

/** Marco de la boca en el destino: eje entre comisuras internas y tablas v(u) de los contornos internos. */
function prepararBoca(R, m, d) {
  const B = R.boca, { sup, inf, nc } = B;
  const c0 = sup[0], c1 = sup[nc];
  const ox = d[c0 * 2], oy = d[c0 * 2 + 1];
  let axx = d[c1 * 2] - ox, axy = d[c1 * 2 + 1] - oy;
  const L = Math.hypot(axx, axy) || 1; axx /= L; axy /= L;
  const nx = -axy, ny = axx; // perpendicular hacia abajo
  const n = Math.min(2047, Math.ceil(L * 2) + 2);
  const llenar = (lista, tab) => {
    let prevU = 0, prevV = 0, k = 0;
    for (let c = 0; c <= nc; c++) {
      const v = lista[c]; const px = d[v * 2] - ox, py = d[v * 2 + 1] - oy;
      let u = px * axx + py * axy; const vv = px * nx + py * ny;
      if (c === 0) { prevU = u; prevV = vv; continue; }
      if (u < prevU) u = prevU; // monotonía
      while (k < n && k * 0.5 <= u) { const t = u - prevU > 1e-6 ? (k * 0.5 - prevU) / (u - prevU) : 0; tab[k] = prevV + Math.max(0, Math.min(1, t)) * (vv - prevV); k++; }
      prevU = u; prevV = vv;
    }
    while (k < n) { tab[k] = prevV; k++; }
  };
  llenar(sup, B.tabU); llenar(inf, B.tabL);
  let gapMax = 0;
  for (let k = 0; k < n; k++) { const g = B.tabL[k] - B.tabU[k]; if (g > gapMax) gapMax = g; }
  B.ox = ox; B.oy = oy; B.axx = axx; B.axy = axy; B.nx = nx; B.ny = ny; B.L = L; B.n = n; B.gapMax = gapMax;
  B.MW = m.marco.anchoBoca;
  return B;
}

/** Cavidad de la boca: color calculado con la distancia a los labios internos (arriba/abajo) y la posición entre comisuras. */
function triCavidad(out, W, H, d, a, b, c, B, col) {
  const ax = d[a * 2], ay = d[a * 2 + 1], bx = d[b * 2], by = d[b * 2 + 1], cx = d[c * 2], cy = d[c * 2 + 1];
  const area = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
  if (Math.abs(area) < 0.05) return 0; // cerrada: nada que pintar
  const { ox, oy, axx, axy, nx, ny, L, n, tabU, tabL, gapMax, MW } = B;
  const fade = Math.max(0, Math.min(1, (gapMax - 0.05 * MW) / (0.09 * MW)));
  const Hmax = Math.min(0.42 * gapMax, 0.085 * MW) * fade;
  const lenguaK = Math.max(0, Math.min(1, (gapMax - 0.18 * MW) / (0.12 * MW)));
  const [cr, cg, cb] = col.cavidad, [dr, dg, db] = col.dientes, [lr, lg, lb] = col.lengua, [er, eg, eb] = col.borde;
  const ns = spans(ax, ay, bx, by, cx, cy, W, H);
  let px = 0;
  for (let q = 0; q < ns; q++) {
    const y = SPANS[q * 3], xi = SPANS[q * 3 + 1], xf = SPANS[q * 3 + 2];
    const yc = y + 0.5;
    let o = y * W + xi;
    for (let x = xi; x < xf; x++, o++) {
      const rx = x + 0.5 - ox, ry = yc - oy;
      const u = rx * axx + ry * axy, v = rx * nx + ry * ny;
      let fk = u * 2; if (fk < 0) fk = 0; else if (fk > n - 1.001) fk = n - 1.001;
      const k = fk | 0, tk = fk - k;
      const vU = tabU[k] + (tabU[k + 1] - tabU[k]) * tk, vL = tabL[k] + (tabL[k + 1] - tabL[k]) * tk;
      const arriba = v - vU, abajo = vL - v, gap = vL - vU;
      let s = u / L; s = s < 0 ? 0 : s > 1 ? 1 : s;
      const lat = Math.sin(Math.PI * s);
      // fondo: más oscuro hacia las comisuras y bajo los dientes
      const sombra = 0.5 + 0.5 * Math.sqrt(lat);
      let r = cr * sombra, g = cg * sombra, bl = cb * sombra;
      if (lenguaK > 0 && gap > 0 && abajo < 0.42 * gap) { const kk = lenguaK * 0.65 * (1 - abajo / (0.42 * gap)) * lat; r += (lr * sombra - r) * kk; g += (lg * sombra - g) * kk; bl += (lb * sombra - bl) * kk; }
      if (Hmax > 0.3) {
        // banda de dientes superiores: no llega a las comisuras (el arco dental se esconde), borde inferior suave
        const ss = s < 0.5 ? s : 1 - s, borde = ss < 0.07 ? 0 : ss > 0.27 ? 1 : (ss - 0.07) / 0.2;
        const h = Hmax * borde * borde * (3 - 2 * borde) * (0.82 + 0.18 * lat);
        if (h > 0.3 && arriba < h + 1.2) {
          const cobertura = Math.max(0, Math.min(1, (h - arriba) / 1.2 + 0.5));
          const rel = Math.max(0, Math.min(1, arriba / Math.max(1, h)));
          // sombra del labio arriba, borde incisal más claro abajo, más oscuro hacia las comisuras
          const tono = (0.66 + 0.3 * rel) * (0.55 + 0.45 * Math.pow(lat, 0.6)) * (arriba < 0.8 ? 0.78 : 1);
          r += (dr * tono - r) * cobertura; g += (dg * tono - g) * cobertura; bl += (db * tono - bl) * cobertura;
        }
      }
      // transición suave contra el borde interno de los labios (antialias en el contorno de la cavidad)
      const e = arriba < abajo ? arriba : abajo;
      if (e < 1.2) { const kk = (1 - Math.max(0, e) / 1.2) * 0.55; r += (er - r) * kk; g += (eg - g) * kk; bl += (eb - bl) * kk; }
      out[o] = 0xff000000 | ((bl > 255 ? 255 : bl < 0 ? 0 : bl) << 16) | ((g > 255 ? 255 : g < 0 ? 0 : g) << 8) | (r > 255 ? 255 : r < 0 ? 0 : r);
    }
    px += xf - xi;
  }
  return px;
}

/**
 * Método de comparación: Canvas 2D por triángulo (clip + setTransform + drawImage). Cavidad = relleno plano;
 * el iris se mueve con la textura de su ojo (sin composición).
 * @param {OffscreenCanvasRenderingContext2D} ctx
 * @param {ImageBitmap} bmp  fuente a W×H
 */
export function rasterizarCanvas2D(R, ctx, bmp, m, d) {
  const { indices, tipo, x0, y0 } = m;
  const { lista, na, caja, total } = activar(R, m, d);
  if (!total) return { rect: null, activos: 0 };
  const [rx, ry, rx1, ry1] = total;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(bmp, rx, ry, rx1 - rx, ry1 - ry, rx, ry, rx1 - rx, ry1 - ry);
  const cav = R.colores.cavidad, W = R.W, H = R.H;
  for (let q = 0; q < na && caja; q++) {
    const t = lista[q];
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    const ax = d[a * 2], ay = d[a * 2 + 1], bx = d[b * 2], by = d[b * 2 + 1], cx = d[c * 2], cy = d[c * 2 + 1];
    const gx = (ax + bx + cx) / 3, gy = (ay + by + cy) / 3;
    const dil = (x, y) => { const l = Math.hypot(x - gx, y - gy) || 1; return [x + (x - gx) / l * 0.5, y + (y - gy) / l * 0.5]; };
    const [pax, pay] = dil(ax, ay), [pbx, pby] = dil(bx, by), [pcx, pcy] = dil(cx, cy);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.beginPath(); ctx.moveTo(pax, pay); ctx.lineTo(pbx, pby); ctx.lineTo(pcx, pcy); ctx.closePath();
    if (tipo[t] === TIPO.BOCA) { ctx.fillStyle = `rgb(${cav[0] | 0},${cav[1] | 0},${cav[2] | 0})`; ctx.fill(); ctx.restore(); continue; }
    ctx.clip();
    const sax = x0[a], say = y0[a], sbx = x0[b], sby = y0[b], scx = x0[c], scy = y0[c];
    const det = (sbx - sax) * (scy - say) - (scx - sax) * (sby - say);
    if (Math.abs(det) < 1e-9) { ctx.restore(); continue; }
    const j11 = (scy - say) / det, j12 = -(scx - sax) / det, j21 = -(sby - say) / det, j22 = (sbx - sax) / det;
    const dx1 = bx - ax, dx2 = cx - ax, dy1 = by - ay, dy2 = cy - ay;
    const A = dx1 * j11 + dx2 * j21, C = dx1 * j12 + dx2 * j22, B = dy1 * j11 + dy2 * j21, D = dy1 * j12 + dy2 * j22;
    ctx.setTransform(A, B, C, D, ax - A * sax - C * say, ay - B * sax - D * say);
    const sx = Math.max(0, Math.floor(Math.min(sax, sbx, scx)) - 2), sy = Math.max(0, Math.floor(Math.min(say, sby, scy)) - 2);
    const sw = Math.min(W, Math.ceil(Math.max(sax, sbx, scx)) + 2) - sx, sh = Math.min(H, Math.ceil(Math.max(say, sby, scy)) + 2) - sy;
    if (sw > 0 && sh > 0) ctx.drawImage(bmp, sx, sy, sw, sh, sx, sy, sw, sh);
    ctx.restore();
  }
  R.sucio = caja;
  return { rect: [rx, ry, rx1 - rx, ry1 - ry], activos: na };
}

/** Superpone las aristas de la malla (depuración): piel blanca, ojo azul, boca roja. */
export function dibujarMalla(ctx, m, d) {
  const colores = ['rgba(255,255,255,0.55)', 'rgba(80,170,255,0.9)', 'rgba(255,70,70,0.95)'];
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.lineWidth = 0.6;
  for (let tp = 0; tp < 3; tp++) {
    ctx.strokeStyle = colores[tp]; ctx.beginPath();
    for (let t = 0; t < m.T; t++) {
      if (m.tipo[t] !== tp) continue;
      const a = m.indices[t * 3], b = m.indices[t * 3 + 1], c = m.indices[t * 3 + 2];
      ctx.moveTo(d[a * 2], d[a * 2 + 1]); ctx.lineTo(d[b * 2], d[b * 2 + 1]); ctx.lineTo(d[c * 2], d[c * 2 + 1]); ctx.closePath();
    }
    ctx.stroke();
  }
  ctx.restore();
}
