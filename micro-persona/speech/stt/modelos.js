// Catálogo de modelos de la escucha (VAD + STT): origen remoto fijado a una revisión, espejo local, tamaños y licencias.
// El espejo local (servir.mjs) publica trabajo/modelos/ en /micropersona/modelos/. En producción se baja del origen
// remoto la primera vez y queda en la Cache API (ver descarga.js).

/** Silero VAD v5 — el .onnx de snakers4/silero-vad (MIT), tal como lo publica @ricky0123/vad-web 0.0.31 (ISC). */
export const MODELO_VAD = Object.freeze({
  id: 'silero-vad-v5',
  local: 'vad/silero_vad_v5.onnx',
  remoto: 'https://cdn.jsdelivr.net/npm/@ricky0123/vad-web@0.0.31/dist/silero_vad_v5.onnx',
  bytes: 2327524,
  sha256: '2623a2953f6ff3d2', // primeros 16 hex
  licencia: 'MIT (modelo, snakers4/silero-vad) · ISC (paquete @ricky0123/vad-web)',
});

const GGML_REV = '5359861c739e955e79d9a303bcbc70fb988958b1';
const TINY_ORT_REV = 'ff4177021cc41f7db950912b73ea4fdf7d01d8e7';

/**
 * Modelos de STT. motor: 'whisper-cpp' (whisper.cpp en WASM, paquete @transcribe/shout 1.0.7, MIT)
 * o 'whisper-ort' (Transformers.js 4.3.2, Apache-2.0, sobre el ONNX Runtime Web 1.31.1 ya incluido).
 */
export const MODELOS_STT = Object.freeze({
  'whisper-tiny-cpp': {
    motor: 'whisper-cpp', nombre: 'Whisper tiny (whisper.cpp, q5_1)',
    archivos: [{ local: 'stt/ggml/ggml-tiny-q5_1.bin', remoto: `https://huggingface.co/ggerganov/whisper.cpp/resolve/${GGML_REV}/ggml-tiny-q5_1.bin`, bytes: 32152673 }],
    licencia: 'MIT (ficha de ggerganov/whisper.cpp)', revision: GGML_REV,
  },
  'whisper-base-cpp': {
    motor: 'whisper-cpp', nombre: 'Whisper base (whisper.cpp, q5_1)',
    archivos: [{ local: 'stt/ggml/ggml-base-q5_1.bin', remoto: `https://huggingface.co/ggerganov/whisper.cpp/resolve/${GGML_REV}/ggml-base-q5_1.bin`, bytes: 59707625 }],
    licencia: 'MIT (ficha de ggerganov/whisper.cpp)', revision: GGML_REV,
  },
  'whisper-tiny-ort': {
    motor: 'whisper-ort', nombre: 'Whisper tiny (Transformers.js + ONNX Runtime, q8)',
    repo: 'onnx-community/whisper-tiny', revision: TINY_ORT_REV, dtype: { encoder_model: 'q8', decoder_model_merged: 'q8' },
    archivos: [
      { ruta: 'config.json', bytes: 2243 }, { ruta: 'generation_config.json', bytes: 3772 },
      { ruta: 'preprocessor_config.json', bytes: 339 }, { ruta: 'tokenizer.json', bytes: 2480466 },
      { ruta: 'tokenizer_config.json', bytes: 282683 },
      { ruta: 'onnx/encoder_model_quantized.onnx', bytes: 10124990 },
      { ruta: 'onnx/decoder_model_merged_quantized.onnx', bytes: 30719241 },
    ],
    licencia: 'onnx-community/whisper-tiny sin campo de licencia; modelo base openai/whisper-tiny: Apache-2.0 (ficha HF) / MIT (repositorio openai/whisper)',
  },
  'whisper-tiny-ort-q4': {
    motor: 'whisper-ort', nombre: 'Whisper tiny (Transformers.js + ONNX Runtime, codificador q4, decodificador q8)',
    repo: 'onnx-community/whisper-tiny', revision: TINY_ORT_REV, dtype: { encoder_model: 'q4', decoder_model_merged: 'q8' },
    archivos: [
      { ruta: 'config.json', bytes: 2243 }, { ruta: 'generation_config.json', bytes: 3772 },
      { ruta: 'preprocessor_config.json', bytes: 339 }, { ruta: 'tokenizer.json', bytes: 2480466 },
      { ruta: 'tokenizer_config.json', bytes: 282683 },
      { ruta: 'onnx/encoder_model_q4.onnx', bytes: 9020667 },
      { ruta: 'onnx/decoder_model_merged_quantized.onnx', bytes: 30719241 },
    ],
    licencia: 'onnx-community/whisper-tiny sin campo de licencia; modelo base openai/whisper-tiny: Apache-2.0 (ficha HF) / MIT (repositorio openai/whisper)',
  },
  // Elegido: mismo cálculo que el anterior (codificador fp32), pero el codificador se descarga con los pesos en
  // float16 (16,5 MB en vez de 32,9 MB; benchmarks/escucha-encoder-fp16.py). Ese archivo no está en Hugging Face:
  // se sirve desde el espejo propio (origen 'local' o stt.baseLocal). Con origen 'remoto' se baja el fp32 original.
  'whisper-tiny-ort-fp16w': {
    motor: 'whisper-ort', nombre: 'Whisper tiny (Transformers.js + ONNX Runtime, codificador con pesos fp16, decodificador q8)',
    repo: 'onnx-community/whisper-tiny', revision: TINY_ORT_REV, dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' },
    reemplazos: [{ ruta: 'onnx/encoder_model.onnx', por: 'onnx/encoder_model_fp16w.onnx' }],
    archivos: [
      { ruta: 'config.json', bytes: 2243 }, { ruta: 'generation_config.json', bytes: 3772 },
      { ruta: 'preprocessor_config.json', bytes: 339 }, { ruta: 'tokenizer.json', bytes: 2480466 },
      { ruta: 'tokenizer_config.json', bytes: 282683 },
      { ruta: 'onnx/encoder_model_fp16w.onnx', bytes: 16518650, sha256: '86cfd64c347cd8ec', derivado: 'onnx/encoder_model.onnx (fp32, 32904992 B, sha256 6642befb640f950d…)' },
      { ruta: 'onnx/decoder_model_merged_quantized.onnx', bytes: 30719241 },
    ],
    licencia: 'onnx-community/whisper-tiny sin campo de licencia; base openai/whisper-tiny Apache-2.0 (HF) / MIT (GitHub); conversión a pesos fp16 propia (benchmarks/escucha-encoder-fp16.py)',
  },
  'whisper-tiny-ort-fp32enc': {
    motor: 'whisper-ort', nombre: 'Whisper tiny (Transformers.js + ONNX Runtime, codificador fp32, decodificador q8)',
    repo: 'onnx-community/whisper-tiny', revision: TINY_ORT_REV, dtype: { encoder_model: 'fp32', decoder_model_merged: 'q8' },
    archivos: [
      { ruta: 'config.json', bytes: 2243 }, { ruta: 'generation_config.json', bytes: 3772 },
      { ruta: 'preprocessor_config.json', bytes: 339 }, { ruta: 'tokenizer.json', bytes: 2480466 },
      { ruta: 'tokenizer_config.json', bytes: 282683 },
      { ruta: 'onnx/encoder_model.onnx', bytes: 32904992 },
      { ruta: 'onnx/decoder_model_merged_quantized.onnx', bytes: 30719241 },
    ],
    licencia: 'onnx-community/whisper-tiny sin campo de licencia; modelo base openai/whisper-tiny: Apache-2.0 (ficha HF) / MIT (repositorio openai/whisper)',
  },
});

/** Modelo elegido por defecto (ver benchmarks/resultados/escucha-*.json). */
export const STT_DEFECTO = 'whisper-tiny-ort-fp16w';

/**
 * Suma de bytes a descargar de un modelo de STT.
 * @param {string} id @param {boolean} [sinEspejo] sin el espejo propio: los archivos convertidos se bajan en su forma original
 */
export function bytesModelo(id, sinEspejo = false) {
  const m = MODELOS_STT[id];
  if (!m) return 0;
  return m.archivos.reduce((a, f) => a + (sinEspejo && f.derivado ? Number(/(\d+) B/.exec(f.derivado)?.[1] || f.bytes) : (f.bytes || 0)), 0);
}
