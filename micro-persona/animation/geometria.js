// Geometría facial de un retrato: 478 landmarks de MediaPipe Face Landmarker (CPU) + 52 blendshapes +
// matriz de transformación facial 4×4. Se extrae UNA vez por personaje y se guarda como geometry.bin.
//
//   const g = await extraerGeometria(blob, { onProgress });
//   const buf = serializarGeometria(g);          // ArrayBuffer compacto (~7 KB)
//   const g2 = leerGeometria(buf);
//
// Coordenadas (las de MediaPipe): x, y normalizadas a [0,1] del ancho/alto de la imagen; z en unidades
// aproximadas de ancho de imagen, menor = más cerca de la cámara. La matriz es column-major.
// MediaPipe se carga en un worker clásico y se libera (worker terminado) al acabar la extracción.

import { OVALO, LABIOS, OJO, PUNTA_NARIZ, LADO_DER, LADO_IZQ, MENTON, FRENTE_ALTA } from './geometria-indices.js';

export const VERSION_GEOMETRIA = 1;
export const MODELO_ROSTRO = '/microimage/c/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const MAGIA = 0x4547504d; // 'MPGE' en little-endian

/**
 * @typedef {Object} Geometria
 * @property {number} version
 * @property {number} width   ancho de la imagen analizada (px)
 * @property {number} height  alto de la imagen analizada (px)
 * @property {Float32Array} landmarks  478×3 (x, y, z) normalizados
 * @property {Object<string, number>} blendshapes  52 categorías de MediaPipe → puntuación 0..1
 * @property {Float32Array} matrix  4×4 column-major (transformación facial de MediaPipe)
 * @property {number} [caras]  rostros detectados (solo en el resultado de extraerGeometria)
 */

/**
 * Extrae la geometría de un retrato con MediaPipe Face Landmarker (delegate CPU) en un worker.
 * Descarga el modelo (3,8 MB) y el WASM de tasks-vision (9,1 MB) informando bytes reales.
 * @param {Blob|ImageBitmap} imagen
 * @param {{onProgress?: (p:{fase:string, recibidos?:number, total?:number})=>void, signal?: AbortSignal, modelo?: string, numFaces?: number}} [op]
 * @returns {Promise<Geometria>}  Lanza si no hay exactamente un rostro (salvo op.permitirVarias).
 */
export async function extraerGeometria(imagen, { onProgress, signal, modelo = MODELO_ROSTRO, numFaces = 2, permitirVarias = false } = {}) {
  const bmp = imagen instanceof ImageBitmap ? imagen : await createImageBitmap(imagen);
  const visionBase = new URL('../vendor/mediapipe', import.meta.url).href;
  const w = new Worker(new URL('../workers/geom-worker.js', import.meta.url)); // clásico, a propósito
  try {
    const res = await new Promise((resolve, reject) => {
      const abortar = () => reject(new DOMException('Cancelado', 'AbortError'));
      if (signal?.aborted) return abortar();
      signal?.addEventListener('abort', abortar, { once: true });
      w.onmessage = (e) => {
        const m = e.data;
        if (m.tipo === 'progreso') onProgress?.(m);
        else if (m.tipo === 'listo') resolve(m.resultado);
        else if (m.tipo === 'error') reject(new Error('MediaPipe: ' + m.mensaje));
      };
      w.onerror = (e) => reject(new Error('Worker de geometría: ' + (e.message || 'error')));
      w.postMessage({ tipo: 'extraer', imagen: bmp, modelo: new URL(modelo, location.href).href, visionBase, numFaces }, [bmp]);
    });
    if (!res.landmarks) throw new Error('No se detectó ningún rostro');
    if (res.caras !== 1 && !permitirVarias) throw new Error(`Se detectaron ${res.caras} rostros; se esperaba uno`);
    return { version: VERSION_GEOMETRIA, width: res.width, height: res.height, landmarks: res.landmarks, blendshapes: res.blendshapes, matrix: res.matrix, caras: res.caras, ms: res.ms };
  } finally {
    w.terminate(); // libera el WASM de MediaPipe y su contexto
  }
}

/**
 * Serializa a binario: cabecera de 24 bytes ('MPGE', versión u16, flags u16, ancho u32, alto u32,
 * nPuntos u32, nBlendshapes u32), landmarks f32[n·3], matriz f32[16], y por cada blendshape:
 * longitud u8 + nombre UTF-8 + valor f32. Todo little-endian.
 * @param {Geometria} g
 * @returns {ArrayBuffer}
 */
export function serializarGeometria(g) {
  const n = g.landmarks.length / 3;
  const enc = new TextEncoder();
  const bs = Object.entries(g.blendshapes || {}).map(([k, v]) => [enc.encode(k).slice(0, 255), v]);
  const tam = 24 + n * 12 + 64 + bs.reduce((a, [k]) => a + 1 + k.length + 4, 0);
  const buf = new ArrayBuffer(tam), dv = new DataView(buf), u8 = new Uint8Array(buf);
  dv.setUint32(0, MAGIA, true); dv.setUint16(4, VERSION_GEOMETRIA, true); dv.setUint16(6, g.matrix ? 1 : 0, true);
  dv.setUint32(8, g.width, true); dv.setUint32(12, g.height, true); dv.setUint32(16, n, true); dv.setUint32(20, bs.length, true);
  let o = 24;
  for (let i = 0; i < n * 3; i++, o += 4) dv.setFloat32(o, g.landmarks[i], true);
  for (let i = 0; i < 16; i++, o += 4) dv.setFloat32(o, g.matrix ? g.matrix[i] : (i % 5 === 0 ? 1 : 0), true);
  for (const [k, v] of bs) { dv.setUint8(o++, k.length); u8.set(k, o); o += k.length; dv.setFloat32(o, v, true); o += 4; }
  return buf;
}

/**
 * Lee un geometry.bin (ArrayBuffer o vista).
 * @param {ArrayBuffer|ArrayBufferView} buf
 * @returns {Geometria}
 */
export function leerGeometria(buf) {
  const ab = buf instanceof ArrayBuffer ? buf : buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const dv = new DataView(ab);
  if (ab.byteLength < 24 || dv.getUint32(0, true) !== MAGIA) throw new Error('geometry.bin: cabecera no reconocida');
  const version = dv.getUint16(4, true);
  if (version !== 1) throw new Error('geometry.bin: versión ' + version + ' no soportada');
  const width = dv.getUint32(8, true), height = dv.getUint32(12, true), n = dv.getUint32(16, true), nb = dv.getUint32(20, true);
  if (n < 468 || n > 1000) throw new Error('geometry.bin: número de puntos inválido');
  let o = 24;
  const landmarks = new Float32Array(n * 3);
  for (let i = 0; i < n * 3; i++, o += 4) landmarks[i] = dv.getFloat32(o, true);
  const matrix = new Float32Array(16);
  for (let i = 0; i < 16; i++, o += 4) matrix[i] = dv.getFloat32(o, true);
  const dec = new TextDecoder(), blendshapes = {};
  for (let i = 0; i < nb; i++) {
    const len = dv.getUint8(o++);
    const k = dec.decode(new Uint8Array(ab, o, len)); o += len;
    blendshapes[k] = dv.getFloat32(o, true); o += 4;
  }
  return { version, width, height, landmarks, blendshapes, matrix };
}

/**
 * Medidas para validar un retrato como personaje (frontal, boca cerrada, ojos abiertos).
 * Ángulos a partir de la matriz facial de MediaPipe (aprox., grados); proporciones en el plano de la imagen.
 * @param {Geometria} g
 */
export function medirRetrato(g) {
  const L = g.landmarks, W = g.width, H = g.height;
  const p = (i) => [L[i * 3] * W, L[i * 3 + 1] * H];
  const d = (a, b) => { const A = p(a), B = p(b); return Math.hypot(A[0] - B[0], A[1] - B[1]); };
  const m = g.matrix; // column-major: R = [[m0 m4 m8],[m1 m5 m9],[m2 m6 m10]]
  const yaw = Math.asin(Math.max(-1, Math.min(1, -m[2]))) * 180 / Math.PI;
  const pitch = Math.atan2(m[6], m[10]) * 180 / Math.PI;
  const roll = Math.atan2(m[1], m[0]) * 180 / Math.PI;
  const anchoBoca = d(LABIOS.comisuras[0], LABIOS.comisuras[1]);
  const ojoD = [p(OJO.der.exterior), p(OJO.der.interior)], ojoI = [p(OJO.izq.exterior), p(OJO.izq.interior)];
  const cD = [(ojoD[0][0] + ojoD[1][0]) / 2, (ojoD[0][1] + ojoD[1][1]) / 2], cI = [(ojoI[0][0] + ojoI[1][0]) / 2, (ojoI[0][1] + ojoI[1][1]) / 2];
  const abertura = (o) => d(o.upper[4], o.lower[4]) / Math.max(1e-6, d(o.exterior, o.interior));
  let xmin = 1e9, xmax = -1e9, ymin = 1e9, ymax = -1e9;
  for (const i of OVALO) { const [x, y] = p(i); xmin = Math.min(xmin, x); xmax = Math.max(xmax, x); ymin = Math.min(ymin, y); ymax = Math.max(ymax, y); }
  const bs = g.blendshapes || {};
  return {
    yaw, pitch, roll,
    rollOjos: Math.atan2(cI[1] - cD[1], cI[0] - cD[0]) * 180 / Math.PI,
    simetriaNariz: Math.min(d(PUNTA_NARIZ, LADO_DER), d(PUNTA_NARIZ, LADO_IZQ)) / Math.max(d(PUNTA_NARIZ, LADO_DER), d(PUNTA_NARIZ, LADO_IZQ)),
    aberturaLabios: d(13, 14) / Math.max(1e-6, anchoBoca),
    aberturaOjoDer: abertura(OJO.der), aberturaOjoIzq: abertura(OJO.izq),
    anchoCaraPx: d(LADO_DER, LADO_IZQ), altoCaraPx: d(FRENTE_ALTA, MENTON),
    cajaCara: [xmin, ymin, xmax, ymax],
    jawOpen: bs.jawOpen ?? null, sonrisa: ((bs.mouthSmileLeft ?? 0) + (bs.mouthSmileRight ?? 0)) / 2,
    parpadeo: ((bs.eyeBlinkLeft ?? 0) + (bs.eyeBlinkRight ?? 0)) / 2,
  };
}
