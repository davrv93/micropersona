// Worker CLÁSICO (no de módulo) para MediaPipe Face Landmarker (tasks-vision 0.10.21, Apache-2.0).
// Motivo: el cargador WASM de tasks-vision usa importScripts(), que no existe en workers de módulo;
// desde un worker clásico la biblioteca se importa con import() dinámico. (La pista viene del trabajo
// sin commit de ~/Downloads/mm-geometrico, micromotion/src/engines/landmark/mediapipe.js.)
//
// Delegate CPU: la inferencia corre en CPU (XNNPACK). Ojo, sin maquillaje: tasks-vision crea internamente
// un contexto WebGL2 sobre un OffscreenCanvas solo para ingerir la imagen (no hay ruta de entrada en CPU
// en el paquete web). Se usa una vez por personaje, nunca por fotograma. El renderizador no usa WebGL.
//
// Mensaje de entrada: {tipo:'extraer', imagen: ImageBitmap, modelo: url .task, visionBase: url, numFaces}
// Salidas: {tipo:'progreso', fase, recibidos, total} … {tipo:'listo', resultado} | {tipo:'error', mensaje}
/* eslint-env worker */

async function descargar(url, fase) {
  const res = await fetch(url);
  if (!res.ok) throw new Error('HTTP ' + res.status + ' en ' + url);
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body) { const b = new Uint8Array(await res.arrayBuffer()); self.postMessage({ tipo: 'progreso', fase, recibidos: b.length, total: b.length }); return b; }
  const lector = res.body.getReader(), trozos = [];
  let recibidos = 0, ultimo = 0;
  for (;;) {
    const { done, value } = await lector.read();
    if (done) break;
    trozos.push(value); recibidos += value.byteLength;
    const ahora = performance.now();
    if (ahora - ultimo > 80) { ultimo = ahora; self.postMessage({ tipo: 'progreso', fase, recibidos, total }); }
  }
  const out = new Uint8Array(recibidos);
  let o = 0; for (const t of trozos) { out.set(t, o); o += t.byteLength; }
  self.postMessage({ tipo: 'progreso', fase, recibidos, total: total || recibidos });
  return out;
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.tipo !== 'extraer') return;
  let landmarker = null, urlWasm = null;
  try {
    const t0 = performance.now();
    const { FilesetResolver, FaceLandmarker } = await import(m.visionBase + '/vision_bundle.mjs');
    const files = await FilesetResolver.forVisionTasks(m.visionBase + '/wasm');
    // El binario WASM se baja aquí para informar bytes reales; el cargador lo toma de un blob: URL.
    const wasm = await descargar(files.wasmBinaryPath, 'motor-wasm');
    urlWasm = URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }));
    files.wasmBinaryPath = urlWasm;
    const modelo = await descargar(m.modelo, 'modelo-rostro');
    self.postMessage({ tipo: 'progreso', fase: 'inicializando' });
    landmarker = await FaceLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetBuffer: modelo, delegate: 'CPU' },
      runningMode: 'IMAGE', numFaces: m.numFaces || 2,
      minFaceDetectionConfidence: 0.4, minFacePresenceConfidence: 0.4,
      outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true,
    });
    const t1 = performance.now();
    self.postMessage({ tipo: 'progreso', fase: 'detectando' });
    const r = landmarker.detect(m.imagen);
    const t2 = performance.now();
    const caras = r.faceLandmarks?.length || 0;
    let resultado = { caras, width: m.imagen.width, height: m.imagen.height, ms: { carga: Math.round(t1 - t0), deteccion: Math.round(t2 - t1) } };
    if (caras > 0) {
      const L = r.faceLandmarks[0];
      const landmarks = new Float32Array(L.length * 3);
      for (let i = 0; i < L.length; i++) { landmarks[i * 3] = L[i].x; landmarks[i * 3 + 1] = L[i].y; landmarks[i * 3 + 2] = L[i].z; }
      const blendshapes = {};
      for (const c of r.faceBlendshapes?.[0]?.categories || []) blendshapes[c.categoryName] = c.score;
      const md = r.facialTransformationMatrixes?.[0]?.data;
      resultado = { ...resultado, landmarks, blendshapes, matrix: md ? Float32Array.from(md) : new Float32Array(16) };
    }
    m.imagen.close?.();
    self.postMessage({ tipo: 'listo', resultado }, resultado.landmarks ? [resultado.landmarks.buffer, resultado.matrix.buffer] : []);
  } catch (err) {
    self.postMessage({ tipo: 'error', mensaje: String(err?.message || err) });
  } finally {
    try { landmarker?.close(); } catch { /* ya liberado */ }
    if (urlWasm) URL.revokeObjectURL(urlWasm);
  }
};
