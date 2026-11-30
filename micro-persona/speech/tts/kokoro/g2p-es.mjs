// g2p-es.mjs — Español escrito → fonemas IPA con el formato que esperan las voces Piper entrenadas
// con espeak-ng (voz «es-419» de Latinoamérica; «es» de España como variante básica).
//
// Código ORIGINAL (licencia MIT, JMD Learning, 2026). No contiene ni deriva de las reglas de espeak-ng
// (GPL-3.0): está escrito a partir de la fonología del español y ajustado comparando SOLO su salida
// (caja negra) con la de espeak-ng en frases de prueba (voz-lab/herramientas/oraculo.py, que no se
// distribuye). Sin dependencias; corre igual en el navegador, en un Web Worker y en Node.
//
//   normalizar(texto)               → texto con números, símbolos, siglas y abreviaturas en palabras
//   fonemizarFrases(texto, opc)     → string[]  una cadena IPA por oración (como Piper: una inferencia por oración)
//   fonemizar(texto, opc)           → string    las oraciones unidas por un espacio
//   opc = { variante: 'es-419' | 'es', normalizar: true }
//
// MicroVoice (28-11-2026): copia de canvix-jmd/voz-lab/g2p-es.mjs (rama etapa-productividad, mismo autor, MIT)
// con tres cambios: (1) variante «es» → «ll» = ʎ, como espeak-ng «es» (lo que vieron Kokoro y KittenTTS 2 al
// entrenarse); (2) promociones «2x1» → «dos por uno»; (3) celulares en grupos «999 888 777» → cifra por cifra.

// ───────────────────────────── Números ─────────────────────────────
const UNIDADES = ['cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve',
  'diez', 'once', 'doce', 'trece', 'catorce', 'quince', 'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve',
  'veinte', 'veintiuno', 'veintidós', 'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete',
  'veintiocho', 'veintinueve']
const DECENAS = ['', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta', 'ochenta', 'noventa']
const CENTENAS = ['', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos', 'seiscientos',
  'setecientos', 'ochocientos', 'novecientos']

function menorDeMil(n) {
  if (n === 0) return ''
  if (n === 100) return 'cien'
  const c = Math.floor(n / 100), r = n % 100
  const partes = []
  if (c) partes.push(CENTENAS[c])
  if (r) {
    if (r < 30) partes.push(UNIDADES[r])
    else {
      const d = Math.floor(r / 10), u = r % 10
      partes.push(u ? `${DECENAS[d]} y ${UNIDADES[u]}` : DECENAS[d])
    }
  }
  return partes.join(' ')
}

/** Entero ≥ 0 en palabras (hasta billones). `apocope`: «uno» → «un» (ante sustantivo). */
export function numeroAPalabras(n, apocope = false) {
  n = Math.floor(Math.abs(n))
  if (n === 0) return 'cero'
  const grupos = [[1e12, 'billón', 'billones'], [1e6, 'millón', 'millones']]
  let out = []
  for (const [base, sing, plur] of grupos) {
    if (n >= base) {
      const q = Math.floor(n / base)
      out.push(q === 1 ? `un ${sing}` : `${numeroAPalabras(q, true)} ${plur}`)
      n %= base
    }
  }
  if (n >= 1000) {
    const q = Math.floor(n / 1000)
    out.push(q === 1 ? 'mil' : `${menorDeMil(q).replace(/(^|\s)uno$/, '$1un').replace(/veintiuno$/, 'veintiún')} mil`)
    n %= 1000
  }
  if (n) out.push(menorDeMil(n))
  let s = out.join(' ').trim()
  if (apocope) s = s.replace(/veintiuno$/, 'veintiún').replace(/(^|\s)uno$/, '$1un')
  return s
}

const ORDINALES = { 1: 'primero', 2: 'segundo', 3: 'tercero', 4: 'cuarto', 5: 'quinto', 6: 'sexto', 7: 'séptimo',
  8: 'octavo', 9: 'noveno', 10: 'décimo', 11: 'undécimo', 12: 'duodécimo', 20: 'vigésimo', 30: 'trigésimo',
  40: 'cuadragésimo', 50: 'quincuagésimo', 100: 'centésimo' }
function ordinal(n, fem) {
  let s = ORDINALES[n]
  if (!s && n > 10 && n < 100) {
    const d = Math.floor(n / 10) * 10, u = n % 10
    s = `${ORDINALES[d] || numeroAPalabras(n)} ${ORDINALES[u] || ''}`.trim()
  }
  if (!s) return numeroAPalabras(n)
  return fem ? s.replace(/o(\s|$)/g, 'a$1') : s
}

function digitosUnoAUno(d) { return [...d].map((x) => UNIDADES[+x]).join(' ') }

/** "1.500", "1,500", "1500", "3,5", "3.75" → palabras. Miles con 3 cifras tras el separador; si no, decimal. */
function cifraAPalabras(txt, apocope) {
  const neg = txt.startsWith('-')
  if (neg) txt = txt.slice(1)
  let ent = txt, dec = null, sep = null
  if (/^\d{1,3}([.,]\d{3})+$/.test(txt) && !/^0[.,]/.test(txt)) ent = txt.replace(/[.,]/g, '')
  else {
    const m = txt.match(/^(\d+)([.,])(\d+)$/)
    if (m) { ent = m[1]; sep = m[2]; dec = m[3] }
  }
  if (/^\d{7,}$/.test(txt)) return digitosUnoAUno(txt) // DNI, RUC, celular: cifra por cifra
  let s = numeroAPalabras(Number(ent), apocope && !dec)
  if (dec != null) {
    const decTxt = dec.length <= 2 && !dec.startsWith('0') ? numeroAPalabras(Number(dec)) : digitosUnoAUno(dec)
    s += ` ${sep === ',' ? 'coma' : 'punto'} ${decTxt}`
  }
  return (neg ? 'menos ' : '') + s
}

// ───────────────────────────── Normalización ─────────────────────────────
const ABREVIATURAS = [
  // abreviatura que cierra oración: conserva el punto final («… a las 7 p. m. Te espero» → «… de la tarde. Te espero»)
  [/\b(a|p)\.\s?m\.(?=\s+[¡¿\p{Lu}]|\s*$)/gu, (m, x) => (x === 'a' ? 'de la mañana.' : 'de la tarde.')],
  [/\betc\.(?=\s+[¡¿\p{Lu}]|\s*$)/gu, 'etcétera.'],
  [/\bDra\./g, 'doctora'], [/\bDr\./g, 'doctor'], [/\bSrta\./g, 'señorita'], [/\bSra\./g, 'señora'], [/\bSr\./g, 'señor'],
  [/\bSres\./g, 'señores'], [/\bUds?\./g, (m) => (m.startsWith('Uds') ? 'ustedes' : 'usted')], [/\bLic\./g, 'licenciado'],
  [/\bIng\./g, 'ingeniero'], [/\bProf\./g, 'profesor'], [/\bAv\./g, 'avenida'], [/\bJr\./g, 'jirón'], [/\bCa\./g, 'calle'],
  [/\bpág\./g, 'página'], [/\bpágs\./g, 'páginas'], [/\betc\./g, 'etcétera'], [/\bp\.\s?ej\./g, 'por ejemplo'],
  [/\baprox\./g, 'aproximadamente'], [/\bdept?o\./g, 'departamento'], [/\bEE\.\s?UU\./g, 'Estados Unidos'],
  [/\bN\.?\s?[º°]\s?/g, 'número '], [/\bnro\.\s?/gi, 'número '], [/\bvs\.?(?=\s)/g, 'contra'], [/\bS\.A\.C?\./g, 'ese a'],
  [/\ba\.\s?m\./g, 'de la mañana'], [/\bp\.\s?m\./g, 'de la tarde'],
]
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
const UNIDADES_MEDIDA = { km: 'kilómetros', kg: 'kilos', cm: 'centímetros', mm: 'milímetros', m: 'metros', g: 'gramos',
  l: 'litros', ml: 'mililitros', h: 'horas', min: 'minutos', s: 'segundos', mb: 'megas', gb: 'gigas', kb: 'kilobytes',
  px: 'píxeles', hz: 'hercios', khz: 'kilohercios', pt: 'puntos', dpi: 'puntos por pulgada' }
const MONEDAS = [[/S\/\.?\s?/g, 'soles'], [/US\$\s?/g, 'dólares'], [/\$\s?/g, 'dólares'], [/€\s?/g, 'euros']]

// Préstamos frecuentes en clase → grafía española que la voz lee con naturalidad
const PRESTAMOS = {
  youtube: 'yutub', google: 'gúgol', facebook: 'feisbuk', whatsapp: 'guatsap', instagram: 'ínstagram', tiktok: 'tiktok',
  online: 'onlain', offline: 'oflain', marketing: 'márketin', click: 'clic', clicks: 'clics', email: 'imeil', emails: 'imeils',
  software: 'sóftuer', hardware: 'járduer', wifi: 'uaifai', show: 'chou', app: 'ap', apps: 'aps', zoom: 'zum',
  powerpoint: 'páuer point', excel: 'éxel', word: 'uord', ok: 'okey', okay: 'okey', laptop: 'láptop', mouse: 'maus',
  router: 'ráuter', feedback: 'fídbak', startup: 'estártap', freelance: 'frílans', login: 'lóguin', password: 'pásuord',
  smartphone: 'esmártfon', iphone: 'áifon', android: 'ándroid', windows: 'uíndous', chrome: 'crom', web: 'web',
  website: 'uébsait', link: 'link', links: 'links', post: 'post', posts: 'posts', blog: 'blog', podcast: 'pódcast',
  streaming: 'estrímin', influencer: 'influénser', branding: 'brándin', layout: 'léiaut', mockup: 'mócap',
  mockups: 'mócaps', template: 'témpleit', templates: 'témpleits', feed: 'fid', reel: 'ril', reels: 'rils',
  story: 'estóri', stories: 'estóris', like: 'láik', likes: 'láiks', selfie: 'sélfi', hashtag: 'jáshtag',
  chatgpt: 'chat yi pi ti', gpt: 'yi pi ti', deepseek: 'dipsik', gemini: 'yéminai', canva: 'canva', pro: 'pro',
}

const LETRAS = { a: 'a', b: 'be', c: 'ce', d: 'de', e: 'e', f: 'efe', g: 'ge', h: 'hache', i: 'i', j: 'jota', k: 'ka',
  l: 'ele', m: 'eme', n: 'ene', ñ: 'eñe', o: 'o', p: 'pe', q: 'cu', r: 'erre', s: 'ese', t: 'te', u: 'u', v: 've',
  w: 'doble u', x: 'equis', y: 'ye', z: 'zeta' }

/** Sigla en mayúsculas: ¿se lee como palabra (ONU, UNI, SUNAT, RUC) o letra por letra (PDF, BCP, DNI, IA)? */
function leerSigla(s) {
  const w = s.toLowerCase()
  const silabable = w.length >= 3 && /[aeiou]/.test(w) &&
    /^(?:[bcdfgjklmnñpqrstvxyz]?(?:[bcfgpt][lr]|[dt]r|ch)?[aeiouáéíóú]{1,2}[nslrdzcmx]?)+$/.test(w) &&
    !/[^aeiou]{3}/.test(w)
  return silabable ? w : [...w].map((c) => LETRAS[c] || c).join(' ')
}

function romanoAEntero(r) {
  const v = { I: 1, V: 5, X: 10, L: 50, C: 100, M: 1000 }
  let n = 0
  for (let i = 0; i < r.length; i++) {
    const a = v[r[i]], b = v[r[i + 1]] || 0
    n += a < b ? -a : a
  }
  return n
}

export function normalizar(texto) {
  let t = String(texto ?? '').normalize('NFC')
  // emojis y símbolos gráficos fuera
  t = t.replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, ' ')
  // comillas fuera; paréntesis, puntos suspensivos y rayas → pausa
  t = t.replace(/[“”"«»‘’`´]/g, ' ').replace(/(\w)'(\w)/g, '$1$2').replace(/'/g, ' ')
  t = t.replace(/\.{3,}|…/g, ',').replace(/\s[—–-]\s|[—–]|\s-(?=\p{L})|(?<=\p{L})-(?=\s|[,.;:!?]|$)/gu, ', ').replace(/[()[\]{}]/g, ', ')
  // correos y direcciones web
  t = t.replace(/\b[\w.+-]+@[\w-]+(\.[\w-]+)+\b/g, (m) => m.replace(/@/g, ' arroba ').replace(/\./g, ' punto ').replace(/[_-]/g, ' '))
  t = t.replace(/\bhttps?:\/\//gi, '').replace(/\bwww\./gi, 'doble u doble u doble u punto ')
  t = t.replace(/\b([a-z0-9-]+)\.(com|pe|org|net|edu|gob|online|io|app)(\.pe)?\b/gi, (m) => m.replace(/\./g, ' punto '))
  for (const [re, rep] of ABREVIATURAS) t = t.replace(re, rep)
  // celulares en grupos (999 888 777, 999-888-777, 999.888.777) → cifra por cifra con pausa entre grupos
  t = t.replace(/\b(9\d{2})[\s.-](\d{3})[\s.-](\d{3})\b/g, (m, a, b, c) => [a, b, c].map(digitosUnoAUno).join(', '))
  // promociones 2x1, 3 x 2 → «dos por uno»
  t = t.replace(/\b(\d{1,2})\s?[xX×]\s?(\d{1,2})\b/g, '$1 por $2')
  // siglo XXI, Juan Pablo II
  t = t.replace(/\b(siglo|siglos)\s+([IVXLC]+)\b/g, (m, s, r) => `${s} ${numeroAPalabras(romanoAEntero(r))}`)
  // fechas 12/11/2026, 5-3-2026, 12/11 → «doce de noviembre de dos mil veintiséis»
  t = t.replace(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b/g, (m, d, mes, a) => {
    if (+mes < 1 || +mes > 12 || +d < 1 || +d > 31) return m
    const anio = a ? ` de ${numeroAPalabras(a.length === 2 ? 2000 + +a : +a)}` : ''
    return `${+d === 1 ? 'primero' : numeroAPalabras(+d)} de ${MESES[+mes - 1]}${anio}`
  })
  // horas 7:30 → siete y treinta
  t = t.replace(/\b(\d{1,2}):(\d{2})\b/g, (m, h, mi) => `${numeroAPalabras(+h)}${+mi ? ' y ' + numeroAPalabras(+mi) : ''}`)
  // ordinales 1.º 2.ª 3er 1er
  t = t.replace(/\b(\d{1,3})\.?\s?([ºo°]|ª|er|ra|do|da|to|ta|vo|va|mo|ma|no|na)(?=\s|[.,;:!?]|$)/g, (m, n, suf) =>
    ordinal(+n, /ª|ra|da|ta|va|ma|na/.test(suf)).replace(/^primero$/, suf === 'er' ? 'primer' : 'primero').replace(/^tercero$/, suf === 'er' ? 'tercer' : 'tercero'))
  // fracciones simples
  t = t.replace(/\b1\/2\b/g, 'un medio').replace(/\b1\/4\b/g, 'un cuarto').replace(/\b3\/4\b/g, 'tres cuartos')
  // monedas antes o después de la cifra: S/ 25.50, $10, 10 soles
  t = t.replace(/(S\/\.?|US\$|\$|€)\s?(-?\d[\d.,]*)/g, (m, mon, num) => {
    const nombre = MONEDAS.find(([re]) => { re.lastIndex = 0; return re.test(mon) })?.[1] || 'soles'
    const mm = num.match(/^(\d[\d.,]*?)[.,](\d{2})$/)
    if (mm && !/^\d{1,3}([.,]\d{3})+$/.test(num)) {
      const centimo = nombre === 'soles' ? 'céntimos' : 'centavos'
      return `${cifraAPalabras(mm[1], true)} ${nombre}${+mm[2] ? ` con ${numeroAPalabras(+mm[2])} ${centimo}` : ''}`
    }
    return `${cifraAPalabras(num, true)} ${nombre}`
  })
  // porcentajes y unidades pegadas a la cifra
  t = t.replace(/(-?\d[\d.,]*)\s?%/g, (m, n) => `${cifraAPalabras(n)} por ciento`)
  t = t.replace(/(\d[\d.,]*)\s?(km|kg|cm|mm|ml|min|mb|gb|kb|px|khz|hz|dpi|pt|m|g|l|h|s)\b(?!\w)/gi, (m, n, u) =>
    `${cifraAPalabras(n)} ${UNIDADES_MEDIDA[u.toLowerCase()]}`)
  t = t.replace(/(\d)\s?°\s?C\b/g, '$1 grados').replace(/°/g, ' grados ')
  // signos sueltos
  t = t.replace(/&/g, ' y ').replace(/\s\+\s|(?<=\d)\+(?=\d)/g, ' más ').replace(/\s=\s/g, ' igual a ').replace(/@/g, ' arroba ').replace(/#(?=\w)/g, ' numeral ')
  // el resto de cifras (con apócope «un/veintiún» si sigue una palabra)
  t = t.replace(/-?\d[\d.,]*\d|-?\d/g, (m, off, s) => {
    const sigue = s.slice(off + m.length).match(/^\s+([a-záéíóúñ]+)/i)
    return cifraAPalabras(m, !!sigue && !/^(y|o|de|por|coma|punto|mil|millones)$/i.test(sigue[1])) + ' '
  })
  // siglas en mayúsculas y camelCase («YouTube» → «You Tube»)
  t = t.replace(/\b[\p{Lu}]{2,6}\b/gu, (m) => (PRESTAMOS[m.toLowerCase()] ? m : leerSigla(m)))
  t = t.replace(/\b(\p{Lu}\p{Ll}+)(\p{Lu}\p{Ll}+)\b/gu, (m, a, b) => (PRESTAMOS[m.toLowerCase()] ? m : `${a} ${b}`))
  // préstamos; y palabras sin vocal («jmd», «pdf» en minúsculas) se deletrean
  t = t.replace(/[\p{L}]+/gu, (w) => PRESTAMOS[w.toLowerCase()] ?? (w.length >= 2 && !/[aeiouáéíóúüy]/i.test(w) ? [...w.toLowerCase()].map((c) => LETRAS[c] || c).join(' ') : w))
  // barras y guiones entre palabras
  t = t.replace(/(?<=\p{L})\/(?=\p{L})/gu, ' o ').replace(/(?<=\p{L})-(?=\p{L})/gu, ' ').replace(/[/\\|*_~^<>]/g, ' ')
  return t.replace(/\s+([,.;:!?])/g, '$1').replace(/,(\s*,)+/g, ',').replace(/^[\s,]+/, '').replace(/([,;:])(?=\S)/g, '$1 ').replace(/\s+/g, ' ').trim()
}

// ───────────────────────────── Fonemización ─────────────────────────────
const NO_ACENTUADAS = new Set(['el', 'la', 'lo', 'los', 'las', 'le', 'les', 'me', 'te', 'se', 'nos', 'os', 'mi', 'mis',
  'tu', 'tus', 'su', 'sus', 'de', 'del', 'a', 'al', 'en', 'con', 'por', 'sin', 'tras', 'que', 'y', 'e', 'o', 'u', 'si',
  'quien', 'quienes', 'cuan'])
const SECUNDARIAS = new Set(['para', 'pero', 'porque', 'como', 'cuando', 'donde', 'adonde', 'hasta', 'desde', 'hacia',
  'sobre', 'entre', 'nuestro', 'nuestra', 'nuestros', 'nuestras', 'vuestro', 'vuestra', 'vuestros', 'vuestras',
  'mientras', 'aunque', 'ante', 'bajo', 'cuanto', 'cuanta', 'cuantos', 'cuantas'])
/** Excepciones léxicas → fonemas ya acentuados (préstamos y grafías irregulares). */
const EXCEPCIONES = {
  méxico: 'mˈɛxiko', mexicano: 'mexikˈano', mexicana: 'mexikˈana', mexicanos: 'mexikˈanos', oaxaca: 'waxˈaka',
  texas: 'tˈexas', ser: 'sˈer', xavier: 'xaβjˈeɾ', jazz: 'dʒˈas', pizza: 'pˈitsa', pizzas: 'pˈitsas',
}

const VOCAL = /[aeiouáéíóúü]/
const FUERTE = /[aeoáéó]/
const ACENTO = { á: 'a', é: 'e', í: 'i', ó: 'o', ú: 'u', ü: 'u' }
const NASAL = new Set(['m', 'n', 'ɲ', 'ŋ'])
const ESPACIO_PALABRA = /[\p{L}]+/gu

/** Letras de una palabra → unidades: { t: 'C'|'V'|'H', f, acento, dieresis, finalY } */
function letrasAUnidades(w, variante) {
  const u = []
  const th = variante === 'es' ? 'θ' : 's'
  const n = w.length
  for (let i = 0; i < n; i++) {
    const c = w[i], nx = w[i + 1] || '', nx2 = w[i + 2] || '', pv = w[i - 1] || ''
    if (VOCAL.test(c)) {
      u.push({ t: 'V', f: ACENTO[c] || c, acento: 'áéíóú'.includes(c), dieresis: c === 'ü' })
      continue
    }
    switch (c) {
      case 'y':
        if (n === 1) u.push({ t: 'V', f: 'i', conjY: true })
        else if (VOCAL.test(nx)) u.push({ t: 'C', f: 'Y' })
        else u.push({ t: 'V', f: 'i', deY: true, finalY: i === n - 1 })
        break
      case 'h':
        if (i > 0 && VOCAL.test(pv) && VOCAL.test(nx)) u.push({ t: 'H' }) // h intervocálica: corta el diptongo
        break
      case 'c':
        if (nx === 'h') { u.push({ t: 'C', f: 'tʃ' }); i++ }
        else if ('eiéí'.includes(nx) && nx) { if (!(pv === 's' && th === 's')) u.push({ t: 'C', f: th }) } // «sc»: piscina
        else u.push({ t: 'C', f: 'k' })
        break
      case 'q':
        u.push({ t: 'C', f: 'k' })
        if (nx === 'u' && 'eiéí'.includes(nx2) && nx2) i++
        break
      case 'g':
        if (nx && 'eiéí'.includes(nx)) u.push({ t: 'C', f: 'x' })
        else if (nx === 'u' && nx2 && 'eiéí'.includes(nx2)) { u.push({ t: 'C', f: 'ɡ' }); i++ }
        else if (nx === 'n' && i === 0) { /* gnomo */ }
        else u.push({ t: 'C', f: 'ɡ' })
        break
      case 'j': u.push({ t: 'C', f: 'x' }); break
      case 'l':
        if (nx === 'l') { u.push({ t: 'C', f: 'LL' }); i++ } else u.push({ t: 'C', f: 'l' })
        break
      case 'r':
        if (nx === 'r') { u.push({ t: 'C', f: 'r' }); i++ }
        else if (i === 0 || 'nls'.includes(pv)) u.push({ t: 'C', f: 'r' })
        else u.push({ t: 'C', f: 'ɾ' })
        break
      case 'ñ': u.push({ t: 'C', f: 'ɲ' }); break
      case 'x':
        if (i === 0) u.push({ t: 'C', f: 's' })
        else {
          u.push({ t: 'C', f: 'k' }, { t: 'C', f: 's' })
          if (nx === 'c' && 'eiéí'.includes(nx2) && nx2) i++ // excelente
          if (nx === 'h') i++ // exhibir
        }
        break
      case 'z': u.push({ t: 'C', f: th }); break
      case 'v': u.push({ t: 'C', f: 'b' }); break
      case 'w': u.push({ t: 'C', f: 'w' }); if (nx === 'h') i++; break
      case 'k': u.push({ t: 'C', f: 'k' }); break
      case 's':
        if (nx === 'h' && (i === 0 || i === n - 2)) { u.push({ t: 'C', f: 'ʃ' }); i++ } // show, Áncash (deshacer: s + h muda)
        else if (!(pv === 's')) u.push({ t: 'C', f: 's' })
        break
      case 'p':
        if (i === 0 && nx === 's') break // psicología
        u.push({ t: 'C', f: 'p' })
        break
      case 'ç': u.push({ t: 'C', f: 's' }); break
      default:
        if ('bdfmnt'.includes(c)) {
          if (c === pv && c !== 'n') break // consonante doble rara (attaché)
          u.push({ t: 'C', f: c })
        }
    }
  }
  return u
}

const esDebil = (v) => !v.acento && (v.f === 'i' || v.f === 'u')
const esFuerte = (v) => v.acento || FUERTE.test(v.f)

/**
 * Agrupa vocales en núcleos. Marca cada vocal con rol: 'n' núcleo, 'g' semivocal que precede (j/w),
 * 'o' semivocal que sigue (ɪ/ʊ/j), 'd' débil en hiato (vocal llena que no lleva acento secundario).
 * Devuelve la lista de sílabas: { nuc: índice de la vocal núcleo, debil: bool, inicio: índice de la 1.ª vocal }.
 */
function nucleos(u) {
  const silabas = []
  let i = 0
  while (i < u.length) {
    if (u[i].t !== 'V') { i++; continue }
    // secuencia de vocales contiguas (sin consonante ni h)
    let j = i
    while (j + 1 < u.length && u[j + 1].t === 'V') j++
    const seq = []
    for (let k = i; k <= j; k++) seq.push(k)
    let p = 0
    while (p < seq.length) {
      const a = u[seq[p]], b = p + 1 < seq.length ? u[seq[p + 1]] : null, c = p + 2 < seq.length ? u[seq[p + 2]] : null
      if (b && esDebil(a) && !a.conjY && (esFuerte(b) || (b.f === 'i' || b.f === 'u'))) {
        // creciente: a = semivocal, b = núcleo (ui, iu, ie, ua, iú…)
        if (b.deY && b.finalY && a.f === 'u') { // «muy»: u núcleo + j final
          a.rol = 'n'; b.rol = 'o'; b.trasDebil = true
          silabas.push({ nuc: seq[p], inicio: seq[p] })
          p += 2
          continue
        }
        a.rol = 'g'; b.rol = 'n'
        const sil = { nuc: seq[p + 1], inicio: seq[p] }
        silabas.push(sil)
        if (c && esDebil(c) && esFuerte(b) && !(p + 3 < seq.length)) { c.rol = 'o'; p += 3 } // triptongo (guay, buey)
        else p += 2
        continue
      }
      if (esFuerte(a) && b && esDebil(b) && !(c && !esDebil(c) && false)) {
        a.rol = 'n'; b.rol = 'o'
        silabas.push({ nuc: seq[p], inicio: seq[p] })
        p += 2
        continue
      }
      a.rol = 'n'
      silabas.push({ nuc: seq[p], inicio: seq[p] })
      p += 1
    }
    i = j + 1
  }
  return silabas
}

/** ¿La semivocal en u[k] va precedida de «líquida inicial» o de grupo consonante+líquida (→ hiato)? */
function hiatoPorLiquida(u, k) {
  const a = u[k - 1], b = u[k - 2]
  if (!a || a.t !== 'C' || !['l', 'ɾ', 'r', 'LL'].includes(a.f)) return false
  if (u[k].f === 'u' && ['ɾ', 'r'].includes(a.f)) return true // peruano, Teruel, carruaje
  if (k - 1 === 0) return true // luego, ruido, llueve
  return !!b && b.t === 'C' // cliente, prueba, Gabriel
}

function sufijoMente(w) {
  return w.length >= 9 && w.endsWith('mente') && !/^(de|cle|vehe|sola)mente$/.test(w)
}

/**
 * Palabra → { fon: string con marcas de acento, primero: fonema inicial, ultimo: fonema final }.
 * `clase`: 'normal' | 'atona' | 'secundaria'. Las alofonías que dependen de la palabra anterior
 * (b/d/g iniciales, n final, y inicial) se resuelven después, en la cláusula.
 */
function palabraAUnidades(w, variante, clase) {
  if (sufijoMente(w)) {
    const a = palabraAUnidades(w.slice(0, -5), variante, 'normal')
    const b = palabraAUnidades('mente', variante, 'normal')
    for (const x of b) x.sinEpsilon = true
    for (const x of b) if (x.marca === 'ˈ' && x.f === 'ɛ') x.f = 'e'
    return a.concat(b)
  }
  const u = letrasAUnidades(w, variante)
  const sil = nucleos(u)
  // hiatos: semivocal tras líquida inicial o grupo C+líquida, y la ü
  for (let k = 0; k < u.length; k++) {
    const v = u[k]
    if (v.t !== 'V' || v.rol !== 'g') continue
    if (v.dieresis || hiatoPorLiquida(u, k)) v.rol = 'd'
  }
  // sílabas para el acento secundario: las débiles en hiato cuentan como sílaba sin acento posible
  const silSec = []
  for (const s of sil) {
    if (u[s.inicio].rol === 'd') silSec.push({ nuc: s.inicio, debil: true })
    silSec.push({ nuc: s.nuc, debil: false })
  }
  // acento primario
  let prim = -1
  const acentuadas = sil.filter((s) => u[s.nuc].acento)
  if (acentuadas.length) prim = sil.indexOf(acentuadas[acentuadas.length - 1])
  else if (sil.length) {
    const fin = w[w.length - 1]
    const llana = /[aeiouns]/.test(fin) && !(fin === 'y')
    prim = llana && sil.length >= 2 ? sil.length - 2 : sil.length - 1
  }
  // vocal con tilde dentro de un diptongo decreciente: «seis» en veintiséis → e + i (sin ɪ)
  if (prim >= 0) {
    const n = sil[prim].nuc
    const sig = u[n + 1]
    if (u[n].acento && sig && sig.t === 'V' && sig.rol === 'o') sig.llena = true
  }
  if (clase !== 'atona' && prim >= 0) {
    const nucPrim = sil[prim].nuc
    u[nucPrim].marca = clase === 'secundaria' ? 'ˌ' : 'ˈ'
    if (clase === 'normal') {
      // secundario: de izquierda a derecha, sílaba no débil rodeada de sílabas sin acento, nunca la última
      const est = silSec.map((s) => (s.nuc === nucPrim ? 2 : 0))
      for (let k = 0; k < silSec.length - 1; k++) {
        if (est[k] || silSec[k].debil) continue
        const prevOk = k === 0 || est[k - 1] === 0
        const sigOk = est[k + 1] === 0
        if (prevOk && sigOk) { est[k] = 1; u[silSec[k].nuc].marca = 'ˌ' }
      }
    }
    // e abierta: tónica + n + consonante (t d s θ k ɡ)
    const e = u[nucPrim]
    if (clase === 'normal' && e.f === 'e' && !e.acento && !(u[nucPrim + 1]?.rol === 'o')) {
      const n1 = u[nucPrim + 1], n2 = u[nucPrim + 2]
      if (n1?.f === 'n' && n2?.t === 'C' && ['t', 'd', 's', 'θ', 'k', 'ɡ'].includes(n2.f)) e.f = 'ɛ'
    }
  }
  return u.filter((x) => x.t !== 'H')
}

function realizarVocal(v) {
  if (v.rol === 'g') return v.f === 'i' ? 'j' : 'w'
  if (v.rol === 'o' && !v.llena) {
    if (v.trasDebil) return v.f === 'i' ? 'j' : 'w'
    return v.f === 'i' ? 'ɪ' : 'ʊ'
  }
  return v.f
}

/** Una cláusula (palabras sin puntuación) → cadena IPA. */
function clausulaAIPA(palabras, variante) {
  if (!palabras.length) return ''
  // clase de cada palabra; la función al final de la cláusula se acentúa (salvo «y»)
  const clases = palabras.map((w) => (NO_ACENTUADAS.has(w) ? 'atona' : SECUNDARIAS.has(w) ? 'secundaria' : 'normal'))
  const ultima = palabras.length - 1
  if (clases[ultima] !== 'normal' && !['y', 'e', 'o', 'u'].includes(palabras[ultima])) clases[ultima] = 'normal'
  const unidades = palabras.map((w, i) => {
    if (EXCEPCIONES[w] && clases[i] === 'normal') return [{ t: 'X', ipa: EXCEPCIONES[w] }]
    return palabraAUnidades(w, variante, clases[i])
  })
  // aplanar con marcas de límite de palabra para la alofonía
  const plano = []
  unidades.forEach((us, i) => {
    us.forEach((x, k) => plano.push({ ...x, pal: i, iniPal: k === 0, finPal: k === us.length - 1 }))
  })
  const out = []
  for (let k = 0; k < plano.length; k++) {
    const x = plano[k]
    const prev = plano[k - 1], next = plano[k + 1], next2 = plano[k + 2]
    const prevF = prev ? (prev.t === 'V' ? 'V' : prev.realizado ?? prev.f) : null
    const nextMisma = next && next.pal === x.pal ? next : null
    let s
    if (x.t === 'X') {
      s = x.ipa
      x.realizado = s[s.length - 1]
    } else if (x.t === 'V') {
      s = (x.marca || '') + realizarVocal(x)
    } else {
      const f = x.f
      const tras = prevF == null ? 'pausa' : NASAL.has(prevF) ? 'nasal' : 'otro'
      const coda = nextMisma && nextMisma.t === 'C' && !(['b', 'ɡ'].includes(f) && ['l', 'ɾ'].includes(nextMisma.f)) && !(f === 'd' && nextMisma.f === 'ɾ')
      if (f === 'b') {
        if (coda) s = ['s', 'x'].includes(nextMisma.f) ? 'β' : 'b'
        else if (!nextMisma && x.finPal && !next) s = 'b'
        else s = tras === 'otro' ? 'β' : 'b'
      } else if (f === 'd') {
        if (x.finPal) s = next && next.t === 'V' ? 'ð' : 'd'
        else if (nextMisma?.rol === 'g' && nextMisma.f === 'u' && plano[k + 2]?.f === 'e') s = 'd' // duerme, dueño
        else if (coda) s = ['m', 'n'].includes(nextMisma.f) ? 'd' : 'ð'
        else s = tras === 'otro' ? 'ð' : 'd'
      } else if (f === 'ɡ') {
        if (x.finPal) s = 'ɡ'
        else if (coda) s = ['n', 'm'].includes(nextMisma.f) ? 'ɡ' : 'ɣ'
        else s = tras === 'otro' ? 'ɣ' : 'ɡ'
      } else if (f === 'n') {
        const sig = next
        const sigF = sig ? (sig.t === 'V' ? 'V' : sig.f) : null
        if (nextMisma) {
          if (['b', 'p'].includes(sigF)) s = 'm'
          else if (['ɡ', 'x'].includes(sigF)) s = 'ŋ'
          else if (sigF === 'Y') { s = ''; next.f = 'ɲ'; next.yaPalatal = true }
          else s = 'n'
        } else if (sig) {
          // límite de palabra
          if (['b', 'p'].includes(sigF)) s = 'm'
          else if (sigF === 'ɡ') s = 'ŋ'
          else if (sigF === 'f' && next2 && next2.pal === sig.pal && ['ɾ', 'l'].includes(next2.f)) s = 'm'
          else s = 'n'
        } else s = 'n'
      } else if (f === 'Y' || (f === 'LL' && x.iniPal && variante !== 'es')) {
        if (x.iniPal && prevF === 'n' && prev && prev.pal !== x.pal) s = 'dʒ'
        else s = 'ʝ'
      } else if (f === 'LL' && variante === 'es') {
        s = 'ʎ'
      } else if (f === 'LL') {
        s = prev && prev.t === 'V' ? 'jj' : 'ʝ'
      } else if (f === 'ɲ' && x.yaPalatal) s = 'ɲ'
      else s = f
      x.realizado = s ? s[s.length - 1] : 'n'
      if (s === '') x.realizado = 'n'
    }
    // separador entre palabras
    if (x.iniPal && k > 0) out.push(' ')
    out.push(s)
  }
  return out.join('')
}

/** Divide en oraciones y cláusulas: [{ clausulas: [{ palabras, term }] }] */
function partir(texto) {
  const oraciones = []
  let clausulas = []
  let buf = ''
  const cerrar = (term) => {
    const palabras = (buf.toLocaleLowerCase('es').normalize('NFD').replace(/([aeiou])[\u0300\u0302\u0308](?![\u0301])/g, (m, v) => (m.endsWith('\u0308') && v === 'u' ? 'ü' : v))
      .normalize('NFC').match(ESPACIO_PALABRA) || [])
    buf = ''
    if (palabras.length) clausulas.push({ palabras, term })
    else if (term && clausulas.length && !clausulas[clausulas.length - 1].term) clausulas[clausulas.length - 1].term = term
  }
  for (const ch of texto) {
    if ('.?!'.includes(ch)) {
      cerrar(ch)
      if (clausulas.length) { oraciones.push(clausulas); clausulas = [] }
    } else if (',:;'.includes(ch)) cerrar(ch)
    else if (ch === '¿' || ch === '¡') buf += ' '
    else buf += ch
  }
  cerrar('')
  if (clausulas.length) oraciones.push(clausulas)
  return oraciones
}

export function fonemizarFrases(texto, { variante = 'es-419', normalizar: norm = true } = {}) {
  const t = norm ? normalizar(texto) : String(texto ?? '').normalize('NFC')
  return partir(t).map((clausulas) => {
    let s = ''
    for (const c of clausulas) {
      s += clausulaAIPA(c.palabras, variante) + c.term
      if (',:;'.includes(c.term) && c.term) s += ' '
    }
    return s.normalize('NFC')
  }).filter((s) => s.trim())
}

export function fonemizar(texto, opciones) {
  return fonemizarFrases(texto, opciones).join(' ')
}
