# MicroPersona

Simulador de entrevistas con un personaje sintético que **escucha, piensa, siente y habla en tu navegador**: sin servidores de IA, sin suscripciones y, después de la primera carga, sin internet.

Demo en vivo: https://jmd-learn.online/micropersona/ui/

## Cómo funciona

```
Micrófono (AudioWorklet 16 kHz) → Silero VAD → Whisper tiny → LFM2.5-350M (llama.cpp en WebAssembly, con wllama)
   → análisis de sentimiento (alegría · preocupación · sorpresa · interés) → Kokoro-82M (voz con tiempos por fonema)
   → rostro animado (MediaPipe + malla 2D: labios sincronizados, parpadeo, mirada, cejas y emociones)
```

## Requisitos

- Node.js 18 o superior (solo para el servidor local; no hay dependencias que instalar).
- Chrome o Edge reciente, en una PC con al menos 4 GB de RAM.

## Iniciar

```bash
git clone https://github.com/davrv93/micropersona.git
cd micropersona
npm run iniciar          # la primera vez baja Transformers.js (445 KB) y verifica su SHA-256
```

Abre http://127.0.0.1:8170/micropersona/ui/ y elige un personaje.

La primera vez la página descarga los modelos desde Hugging Face, con la revisión fijada: unos 330 MB en total, incluidos el modelo de lenguaje (209 MB), la voz y el reconocimiento de voz. Quedan guardados en el navegador; las siguientes veces abre sin internet.

## Adaptarlo a tu caso

- **Crear personaje** (en la página): nombre, biografía, conocimientos, personalidad (formalidad, amabilidad, humor, extensión de respuestas), tipo de entrevista, rol (entrevista o le entrevistan) y voz.
- **Archivo `.persona`**: exporta e importa personajes completos (ejemplos en `micro-persona/personajes/`).
- **SDK**: `micro-persona/sdk/micropersona.js` para integrarlo en tu propia web.
- **Emociones**: el léxico está en `micro-persona/conversation/sentimiento.js` y las expresiones en `micro-persona/animation/motion-mixer.js` (`EMOCIONES`).
- **Retratos nuevos**: el generador de rostros (MobileStyleGAN y MediaPipe) no viene incluido. Para usarlo, coloca sus modelos en `modelos/a/` y `modelos/c/`, que `servir.mjs` publica en `/microimage/`. Los tres personajes de ejemplo ya traen su retrato.

## Pruebas

```bash
npm test     # 79 pruebas unitarias con node:test
```

## Licencias

Los modelos y las bibliotecas tienen sus propias licencias; el detalle está en [LICENCIAS.md](LICENCIAS.md). Ten en cuenta dos condiciones:

- Los rostros de ejemplo provienen de MobileStyleGAN entrenado con FFHQ, que es de uso no comercial.
- El modelo LFM2.5 se distribuye bajo la LFM Open License v1.0.

Los rostros y las voces son sintéticos: ningún personaje representa a una persona real.

---

JMD Learning · Taller de Creación de Imágenes y Entrenamiento de Modelos
