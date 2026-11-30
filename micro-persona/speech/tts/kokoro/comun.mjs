// comun.mjs — utilidades compartidas por los motores de MicroVoice (navegador, Web Worker y Node).
// Licencia MIT (JMD Learning, 2026). Sin dependencias.

export const texto = (bytes) => new TextDecoder().decode(bytes)
export const json = (bytes) => JSON.parse(texto(bytes))

/** .npy (float32/float64/int64, little endian, C order) → { data, shape } */
export function leerNpy(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  if (u8[0] !== 0x93 || String.fromCharCode(...u8.subarray(1, 6)) !== 'NUMPY') throw new Error('npy inválido')
  const mayor = u8[6]
  const lh = mayor === 1 ? u8[8] | (u8[9] << 8) : new DataView(u8.buffer, u8.byteOffset + 8, 4).getUint32(0, true)
  const ini = mayor === 1 ? 10 : 12
  const cab = texto(u8.subarray(ini, ini + lh))
  const descr = /'descr':\s*'([^']+)'/.exec(cab)[1]
  const shape = /'shape':\s*\(([^)]*)\)/.exec(cab)[1].split(',').map((x) => x.trim()).filter(Boolean).map(Number)
  if (/'fortran_order':\s*True/.test(cab)) throw new Error('npy en orden Fortran no soportado')
  const off = ini + lh
  const buf = u8.slice(off).buffer // copia alineada
  let data
  if (descr === '<f4') data = new Float32Array(buf)
  else if (descr === '<f8') data = Float32Array.from(new Float64Array(buf))
  else if (descr === '<i8') data = new BigInt64Array(buf)
  else throw new Error(`npy: tipo ${descr} no soportado`)
  return { data, shape }
}

/** .npz sin comprimir (np.savez) → { nombre: { data, shape } }. Lee el directorio central del ZIP. */
export function leerNpz(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength)
  let eocd = -1
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) throw new Error('npz: no es un ZIP')
  const n = dv.getUint16(eocd + 10, true)
  let p = dv.getUint32(eocd + 16, true)
  const out = {}
  for (let k = 0; k < n; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('npz: directorio dañado')
    const metodo = dv.getUint16(p + 10, true)
    let tam = dv.getUint32(p + 20, true)
    const ln = dv.getUint16(p + 28, true), le = dv.getUint16(p + 30, true), lc = dv.getUint16(p + 32, true)
    let loc = dv.getUint32(p + 42, true)
    const nombre = texto(u8.subarray(p + 46, p + 46 + ln))
    // ZIP64 (np.savez lo usa a veces): tamaños en el campo extra
    if (tam === 0xffffffff || loc === 0xffffffff) {
      let q = p + 46 + ln
      const fin = q + le
      while (q < fin) {
        const id = dv.getUint16(q, true), sz = dv.getUint16(q + 2, true)
        if (id === 1) {
          let r = q + 4
          if (tam === 0xffffffff) { r += 8; tam = Number(dv.getBigUint64(r, true)); r += 8 } // sin comprimir, luego comprimido
          if (loc === 0xffffffff) loc = Number(dv.getBigUint64(r, true))
        }
        q += 4 + sz
      }
    }
    if (metodo !== 0) throw new Error('npz comprimido: usa np.savez, no savez_compressed')
    const lnl = dv.getUint16(loc + 26, true), lel = dv.getUint16(loc + 28, true)
    const ini = loc + 30 + lnl + lel
    out[nombre.replace(/\.npy$/, '')] = leerNpy(u8.subarray(ini, ini + tam))
    p += 46 + ln + le + lc
  }
  return out
}

/** Palabras habladas (texto ya normalizado) ↔ grupos IPA separados por espacio → tiempos de palabra. */
export function palabrasDesdeFonemas(textoNormal, fonemas) {
  const palabras = String(textoNormal).match(/[\p{L}\p{N}]+/gu) || []
  // grupos: fonemas contiguos sin espacio ni puntuación
  const grupos = []
  let g = null
  for (const f of fonemas) {
    if (f.p === ' ' || /^[.,;:!?¡¿…—"()“”]$/.test(f.p)) { if (g) { grupos.push(g); g = null } continue }
    if (!g) g = { start: f.start, end: f.end }
    else g.end = f.end
  }
  if (g) grupos.push(g)
  if (!palabras.length || !grupos.length) return []
  if (palabras.length === grupos.length) return palabras.map((w, i) => ({ w, start: r3(grupos[i].start), end: r3(grupos[i].end) }))
  // si no cuadran (raro), reparto proporcional de grupos entre palabras, en orden
  const out = []
  for (let i = 0; i < palabras.length; i++) {
    const a = Math.floor((i * grupos.length) / palabras.length), b = Math.max(a, Math.floor(((i + 1) * grupos.length) / palabras.length) - 1)
    out.push({ w: palabras[i], start: r3(grupos[a].start), end: r3(grupos[b].end), aproximado: true })
  }
  return out
}

export const r3 = (x) => Math.round(x * 1000) / 1000

/** Fonemas con tiempos a partir de símbolos y duraciones (en muestras). */
export function fonemasConTiempo(simbolos, muestras, sr, desde = 0) {
  const out = []
  let t = desde
  for (let i = 0; i < simbolos.length; i++) {
    const d = muestras[i] / sr
    out.push({ p: simbolos[i], start: r3(t), end: r3(t + d) })
    t += d
  }
  return out
}

/** Concatena trozos Float32 con silencios. */
export function unir(trozos, sr, silencio) {
  const gap = Math.round(silencio * sr)
  const total = trozos.reduce((a, t, i) => a + t.length + (i ? gap : 0), 0)
  const out = new Float32Array(total)
  let o = 0
  trozos.forEach((t, i) => { if (i) o += gap; out.set(t, o); o += t.length })
  return out
}

export function fundidos(w, sr, ms = 5) {
  const f = Math.min(Math.round((sr * ms) / 1000), w.length >> 3)
  for (let i = 0; i < f; i++) { const g = i / f; w[i] *= g; w[w.length - 1 - i] *= g }
  return w
}

/** Float32 [-1,1] → WAV PCM 16 bits mono (ArrayBuffer). */
export function aWav(pcm, sr) {
  const n = pcm.length
  const buf = new ArrayBuffer(44 + n * 2)
  const dv = new DataView(buf)
  const ascii = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)) }
  ascii(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); ascii(8, 'WAVE'); ascii(12, 'fmt ')
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, sr, true)
  dv.setUint32(28, sr * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); ascii(36, 'data'); dv.setUint32(40, n * 2, true)
  for (let i = 0; i < n; i++) { const x = Math.max(-1, Math.min(1, pcm[i])); dv.setInt16(44 + i * 2, x < 0 ? x * 0x8000 : x * 0x7fff, true) }
  return buf
}

/** Normaliza al pico pedido (para comparar de oído sin que gane el más fuerte). Devuelve copia. */
export function normalizarPico(pcm, pico = 0.9) {
  let m = 0
  for (const x of pcm) { const a = Math.abs(x); if (a > m) m = a }
  const out = new Float32Array(pcm)
  if (m > 0) { const g = pico / m; for (let i = 0; i < out.length; i++) out[i] *= g }
  return out
}

/** Remuestreo lineal (solo para muestras de escucha y para alinear; no para inferencia). */
export function remuestrear(pcm, de, a) {
  if (de === a) return pcm
  const n = Math.round((pcm.length * a) / de)
  const out = new Float32Array(n)
  const k = de / a
  for (let i = 0; i < n; i++) { const x = i * k, j = Math.floor(x), f = x - j; out[i] = (pcm[j] ?? 0) * (1 - f) + (pcm[j + 1] ?? 0) * f }
  return out
}

export const ahora = () => (globalThis.performance ? performance.now() : Date.now())
