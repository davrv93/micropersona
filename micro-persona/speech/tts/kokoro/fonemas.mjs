// fonemas.mjs — de la salida de g2p-es.mjs (IPA estilo espeak-ng) a lo que vieron al entrenarse
// Kokoro v1.0 y KittenTTS 2 (misaki EspeakG2P: espeak-ng «es» con with_stress, tie='^' y la tabla e2m).
// Licencia MIT (JMD Learning, 2026).
//
// La tabla e2m de misaki convierte los fonemas «atados» de espeak en un símbolo:
//   a^ɪ→I  a^ʊ→W  e^ɪ→A  o^ʊ→O  ɔ^ɪ→Y  t^ʃ→ʧ  d^ʒ→ʤ  t^s→ʦ  d^z→ʣ  ə^ʊ→Q  s^s→S
// Medido con el oráculo (espeak-ng «es», herramientas/oraculo_misaki_es.py): en español aparecen
// aɪ→I, eɪ→A, aʊ→W, tʃ→ʧ; «oɪ» y «eʊ» quedan como dos símbolos (no están en la tabla).
import { fonemizarFrases, normalizar } from './g2p-es.mjs'

const E2M = [['aɪ', 'I'], ['aʊ', 'W'], ['eɪ', 'A'], ['oʊ', 'O'], ['ɔɪ', 'Y'], ['tʃ', 'ʧ'], ['dʒ', 'ʤ']]

/** IPA de g2p-es → símbolos Kokoro/Kitten. */
export function aMisaki(ipa) {
  let s = ipa
  for (const [a, b] of E2M) s = s.split(a).join(b)
  return s.replace(/[¿¡]/g, '')
}

/**
 * Texto → oraciones en símbolos Kokoro/Kitten.
 * acento: 'es' = como se entrenaron (θ, ʎ); 'es-419' = seseo y yeísmo (latinoamericano), símbolos del mismo vocabulario.
 */
export function fonemasMisaki(textoCrudo, { acento = 'es-419' } = {}) {
  const normal = normalizar(textoCrudo)
  const frases = fonemizarFrases(normal, { variante: acento === 'es' ? 'es' : 'es-419', normalizar: false })
  return { normal, frases: frases.map(aMisaki) }
}

/** Símbolos → ids del vocabulario; descarta lo que no esté (como hace kittenml). */
export function aIds(simbolos, vocab) {
  const ids = [], usados = []
  for (const ch of simbolos) {
    if (vocab[ch] !== undefined) { ids.push(vocab[ch]); usados.push(ch) } else if ('()'.includes(ch) && vocab[','] !== undefined) { ids.push(vocab[',']); usados.push(',') }
  }
  return { ids, usados }
}

/** Agrupa oraciones en trozos de hasta `max` símbolos (corta en oraciones; nunca a mitad de palabra). */
export function trozos(frases, max) {
  const out = []
  let cur = ''
  for (const f of frases) {
    if (cur && cur.length + 1 + f.length > max) { out.push(cur); cur = f } else cur = cur ? `${cur} ${f}` : f
    while (cur.length > max) {
      const corte = cur.lastIndexOf(' ', max)
      const c = corte > 0 ? corte : max
      out.push(cur.slice(0, c)); cur = cur.slice(c).trim()
    }
  }
  if (cur) out.push(cur)
  return out
}
