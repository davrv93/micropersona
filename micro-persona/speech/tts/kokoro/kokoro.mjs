// kokoro.mjs — Kokoro-82M v1.0 en español con el ONNX «timestamped» de onnx-community (devuelve durations).
// Receta de kokoro-js (Apache-2.0): ids = [0] + fonemas + [0] (máx. 510); estilo = voz[min(nº fonemas, 509)];
// voces .bin = float32 [510, 1, 256]. Fonemas: g2p-es.mjs (MIT) + tabla e2m, sin espeak-ng ni phonemizer (GPL).
// Licencia de este archivo: MIT (JMD Learning, 2026).
import { json, fonemasConTiempo, palabrasDesdeFonemas, unir, ahora, r3 } from './comun.mjs'
import { fonemasMisaki, aIds, trozos } from './fonemas.mjs'

export const SR = 24000
const REPO = 'Kokoro-82M-v1.0-ONNX-timestamped'
export const VOCES_KOKORO = [
  { id: 'ef_dora', nombre: 'Dora', genero: 'f' },
  { id: 'em_alex', nombre: 'Alex', genero: 'm' },
  { id: 'em_santa', nombre: 'Santa', genero: 'm' },
]
export const VARIANTES_KOKORO = { q8: 'onnx/model_quantized.onnx', q8f16: 'onnx/model_q8f16.onnx', q4f16: 'onnx/model_q4f16.onnx', fp32: 'onnx/model.onnx', w8: 'onnx/model_w8.onnx', w4: 'onnx/model_w4.onnx', mix: 'onnx/model_mix.onnx' }
const ARCHIVOS = VARIANTES_KOKORO

export async function crearKokoro({ ort, leer, cuant = 'q8', sesion = {}, voces: cuales = VOCES_KOKORO.map((v) => v.id) }) {
  const t0 = ahora()
  const [tk, modelo, ...vb] = await Promise.all([
    leer(`${REPO}/tokenizer.json`).then(json),
    leer(`${REPO}/${ARCHIVOS[cuant]}`, 'modelo'),
    ...cuales.map((v) => leer(`${REPO}/voices/${v}.bin`, 'voces')),
  ])
  const t1 = ahora()
  const s = await ort.InferenceSession.create(modelo, sesion)
  const t2 = ahora()
  const vocab = tk.model.vocab
  const paquetes = Object.fromEntries(cuales.map((v, i) => [v, new Float32Array(vb[i].slice().buffer)]))

  return {
    id: `kokoro-${cuant}`,
    nombre: `Kokoro-82M ${cuant.toUpperCase()}`,
    sampleRate: SR,
    voces: VOCES_KOKORO.filter((v) => cuales.includes(v.id)),
    tiempos: 'nativos (variante ONNX «timestamped»: salida «durations»)',
    ms: { descarga: t1 - t0, sesion: t2 - t1 },
    async synthesize(textoCrudo, { voice, speed = 1, acento = 'es-419' } = {}) {
      const a = ahora()
      const voz = paquetes[voice || cuales[0]]
      if (!voz) throw new Error(`Voz «${voice}» no cargada en Kokoro`)
      const { normal, frases } = fonemasMisaki(textoCrudo, { acento })
      const b = ahora()
      const partes = [], fonemas = []
      let t = 0
      for (const [k, ps] of trozos(frases, 400).entries()) {
        const { ids, usados } = aIds(ps, vocab)
        if (!ids.length) continue
        const n = Math.min(ids.length, 509)
        const tok = [0, ...ids.slice(0, n), 0]
        const st = voz.subarray(n * 256, n * 256 + 256)
        const out = await s.run({
          input_ids: new ort.Tensor('int64', BigInt64Array.from(tok, BigInt), [1, tok.length]),
          style: new ort.Tensor('float32', Float32Array.from(st), [1, 256]),
          speed: new ort.Tensor('float32', Float32Array.of(speed), [1]),
        })
        const w = out.waveform.data
        const dur = Array.from(out.durations.data, Number)
        const total = dur.reduce((x, y) => x + y, 0)
        const spm = w.length / Math.max(total, 1e-6) // muestras por unidad de duración
        if (k) t += 0.15
        fonemas.push(...fonemasConTiempo(usados.slice(0, n), dur.slice(1, 1 + n).map((d) => d * spm), SR, t + (dur[0] * spm) / SR))
        partes.push(Float32Array.from(w, (x) => Math.max(-1, Math.min(1, x))))
        t += w.length / SR
      }
      const pcm = unir(partes, SR, 0.15)
      const c = ahora()
      return { pcm, sampleRate: SR, phonemes: fonemas, words: palabrasDesdeFonemas(normal, fonemas), texto: normal, ipa: frases.join(' '), ms: { g2p: r3(b - a), inferencia: r3(c - b) } }
    },
    async release() { await s.release?.() },
  }
}
