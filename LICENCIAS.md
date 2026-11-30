# MicroPersona — inventario de modelos y bibliotecas

Todo lo que la página descarga o ejecuta, con su versión, su tamaño y su licencia. Revisado el 28-11-2026; Piper sustituido por Kokoro-82M el mismo día (decisión del usuario).

Los modelos no van en git: en desarrollo se sirven desde `trabajo/modelos/` y en la web se descargan la primera vez desde su origen, con la revisión fijada. Las bibliotecas se copian a `micro-persona/vendor/` con `node micro-persona/herramientas/preparar-vendor.mjs`; el inventario con SHA-256 queda en `vendor/inventario.json`.

## Modelos

| Componente | Archivo | Origen (revisión fija) | Tamaño | Licencia | Cuándo se descarga |
|---|---|---|---|---|---|
| Modelo de lenguaje local (por defecto) | `LFM2.5-350M-QAD-Q4_0.gguf` | `LiquidAI/LFM2.5-350M-GGUF` @ `657e078c94084481950a2d555a941481f715536b`, SHA-256 `3d10b6ab…05b1d` | 219 312 832 B (209 MiB) | **LFM Open License v1.0**. El uso comercial es gratis solo por debajo de 10 M USD de ingresos anuales. **No es Apache.** | Al preparar la primera entrevista |
| Modelo de lenguaje alternativo (no se distribuye) | `Qwen3-0.6B-Q4_K_M.gguf` | `unsloth/Qwen3-0.6B-GGUF` @ `50968a44…` | 396,7 MB | Apache-2.0 | Nunca por defecto: se descartó por memoria |
| Voz (por defecto: Q8) | `onnx/model_quantized.onnx` (Q8 dinámica publicada) + `voices/{em_alex,em_santa,ef_dora}.bin` (510 KB c/u) + `tokenizer.json` | `onnx-community/Kokoro-82M-v1.0-ONNX-timestamped` @ `dd4401a9add81ac692d20e240d22ec9dda82cc29`, SHA-256 `c0c02b32…132c` | 92 361 055 B (88,1 MiB) | **Apache-2.0** (pesos Kokoro-82M de hexgrad; conversión de onnx-community) | Al preparar la primera entrevista |
| Voz (alternativa W4) | `onnx/model_w4.onnx`: int4 solo de pesos, por bloques, sobre el grafo «timestamped» (`herramientas/cuantizar_pesos.py`, de mv-voz `eab2ab8`, MIT) | Generado por el frente V; **no está en Hugging Face**: se aloja en el espejo propio. SHA-256 `3989a649…6550` | 44 763 972 B (42,7 MiB) | Apache-2.0 (derivado) | Con `tts.cuant = 'w4'` |
| Duraciones por fonema | Salida nativa `durations` de la variante «timestamped» (sin parches) | — | — | — | — |
| Detección de voz | `silero_vad_v5.onnx` | `@ricky0123/vad-web@0.0.31/dist/` (ISC); el modelo es snakers4/silero-vad | 2 327 524 B | MIT | Al activar el micrófono |
| Reconocimiento de voz | Whisper tiny: `decoder_model_merged_quantized.onnx` + `encoder_model_fp16w.onnx` (codificador con pesos en fp16, conversión propia) + tokenizador | `onnx-community/whisper-tiny` @ `ff4177021cc41f7db950912b73ea4fdf7d01d8e7` | 50,0 MB (47,7 MiB) | Modelo base `openai/whisper-tiny`: Apache-2.0 en su ficha de HF y MIT en GitHub. El repositorio onnx-community no declara licencia | Al activar el micrófono |
| Reconocimiento alternativo (opcional, no por defecto) | `ggml-tiny-q5_1.bin` / `ggml-base-q5_1.bin` | `ggerganov/whisper.cpp` @ `5359861c…` | 30,7 / 56,9 MiB | MIT | Nunca por defecto: es demasiado lento |
| Generador de rostros (solo al crear un personaje) | `mobilestylegan_ffhq_v2-{map,synth}.onnx` | Los de MicroImage (`/microimage/a/`) | 8,4 + 93,4 MB | El código es Apache-2.0. Los pesos no traen licencia explícita: se destilaron de StyleGAN2-FFHQ (NVIDIA Source Code License-NC; FFHQ CC BY-NC-SA 4.0). **Tratar como no comercial hasta verificarlo** | Solo en «Crear personaje» |
| Geometría facial (solo al crear) | `face_landmarker.task` | El de MicroImage (`/microimage/c/…`) | 3,8 MB | Apache-2.0 (ficha del modelo no revisada de nuevo) | Solo en «Crear personaje» |

Por qué los modelos superan el tope de unos 50 MB:
- **El modelo de lenguaje (209 MiB)** es la excepción que admitía el pedido: no hay un modelo conversacional útil en español por debajo de 50 MB.
- **El generador de rostros (93 MB)** se usa solo al crear un personaje y se libera enseguida. La entrevista no lo carga.

## Bibliotecas que corren en la página

| Biblioteca | Versión | Licencia | Uso |
|---|---|---|---|
| wllama (llama.cpp en WebAssembly) | 4.0.0 | MIT (llama.cpp: MIT) | Modelo de lenguaje local |
| onnxruntime-web | 1.31.1 | MIT | Voz, detección de voz, reconocimiento, generador de rostros |
| Transformers.js (`transformers.web.min.js`) | 4.3.2 | Apache-2.0 | Tokenizador y bucle de Whisper (sobre nuestro onnxruntime-web) |
| @transcribe/shout (whisper.cpp en WebAssembly) | 1.0.7 | MIT | Reconocimiento alternativo; no es el predeterminado |
| MediaPipe tasks-vision | 0.10.21 | Apache-2.0 | Geometría facial al crear un personaje |
| delaunator | 5.0.1 | ISC | Triangulación del retrato |
| robust-predicates | (dependencia de delaunator) | Unlicense | Ídem |
| g2p-es + fonemas misaki (fonemizador español) | propio, de mv-voz `eab2ab8` (MicroVoice) | MIT | Fonemas para Kokoro y para los visemas. No usa espeak-ng ni phonemizer (GPL-3.0) |

## Solo en desarrollo (no se publican)

Playwright (Apache-2.0), esbuild (MIT), chrome-headless-shell (Chromium, BSD), Python `onnx` 1.23.2 (Apache-2.0) para convertir modelos, y voces de macOS `say` para generar el audio de prueba del micrófono. Este audio es sintético: no se usó la voz de ninguna persona real.

## Atribuciones que debe mostrar la interfaz

- «Voz: Kokoro-82M v1.0 (hexgrad, Apache-2.0), versión ONNX de onnx-community.»
- «Modelo de lenguaje: LFM2.5-350M de Liquid AI (LFM Open License v1.0).»
- «Rostros sintéticos generados con MobileStyleGAN (FFHQ, uso no comercial).»
