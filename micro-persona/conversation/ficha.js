// Ficha de datos del personaje: la ÚNICA fuente de sus datos biográficos.
// Un modelo pequeño (350M) inventa años, empresas y estudios aunque el prompt se lo prohíba (medido). Por eso:
//  1. Enrutador: si la pregunta es biográfica y la ficha tiene ese dato, la primera frase de la respuesta ES el dato
//     de la ficha (sin pasar por el modelo). Si la ficha no lo tiene: «No tengo ese dato» y se reconduce la charla.
//  2. Guardia de salida: cada frase del modelo que afirma un dato personal (primera persona + cifra o nombre propio
//     en contexto biográfico) que no esté en la ficha ni en la identidad se sustituye por «No tengo ese dato».
// Reglas deterministas y comprobables (tests/unit/ficha.test.mjs). No son un detector perfecto: ver estado-P.md.

/** Expresión con límites de palabra que entienden tildes y eñes (\\b de JS solo conoce ASCII). */
const pal = (src) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${src})(?![\\p{L}\\p{N}])`, 'iu');

/** Temas de la ficha y cómo se reconocen en una pregunta. */
export const TEMAS_FICHA = Object.freeze({
  edad: pal(String.raw`qu[eé] edad|cu[aá]ntos años tienes|tu edad|años tienes`),
  origen: pal(String.raw`d[oó]nde naciste|de d[oó]nde eres|d[oó]nde creciste|tu nacionalidad|eres de d[oó]nde|tu pa[ií]s`),
  residencia: pal(String.raw`d[oó]nde vives|en qu[eé] ciudad vives|vives en`),
  estudios: pal(String.raw`estudiaste|tu universidad|qu[eé] universidad|tu carrera|tus estudios|tu formaci[oó]n|t[ií]tulo|maestr[ií]a|doctorado|te graduaste`),
  habilidades: pal(String.raw`tus habilidades|cu[aá]les son tus habilidades|qu[eé] sabes hacer|en qu[eé] eres buen[oa]|tus fortalezas|tus competencias|qu[eé] dominas|tus conocimientos`),
  experiencia: pal(String.raw`a[nñ]os de experiencia|cu[aá]nta experiencia|qu[eé] experiencia tienes|tu experiencia|cu[aá]nto tiempo llevas|desde cu[aá]ndo trabajas|tu trayectoria`),
  trabajo: pal(String.raw`d[oó]nde trabajas|en qu[eé] empresa|para qui[eé]n trabajas|tu empresa|tu cargo|tu puesto|trabajo actual`),
  inicio: pal(String.raw`c[oó]mo empezaste|cu[aá]ndo empezaste|tu primer trabajo|c[oó]mo llegaste a`),
  familia: pal(String.raw`tu familia|tienes hijos|est[aá]s casad[oa]|tu pareja|tu esposa|tu esposo|tus hermanos|tus padres`),
  aficiones: pal(String.raw`hobbies?|aficiones|tiempo libre|pasatiempos|qu[eé] te gusta hacer`),
  idiomas: pal(String.raw`idiomas|hablas ingl[eé]s|qu[eé] lenguas hablas`),
  logros: pal(String.raw`premios?|tus logros|mayor logro|reconocimientos?`),
  salario: pal(String.raw`salario|sueldo|cu[aá]nto ganas`),
});
export const NO_TENGO = 'No tengo ese dato.';

/** Tema biográfico de la pregunta (el primero que coincide) o null. */
export function temaDe(pregunta) {
  for (const [t, re] of Object.entries(TEMAS_FICHA)) if (re.test(pregunta)) return t;
  return null;
}

/** Respuesta desde la ficha: {tema, frase} con el dato, {tema, frase: NO_TENGO + reconducción}, o null si no es biográfica. */
export function responderDesdeFicha(identidad, pregunta) {
  const tema = temaDe(pregunta);
  if (!tema) return null;
  const dato = (identidad.facts || []).find((f) => f.topic === tema);
  if (dato) return { tema, frase: dato.text, enFicha: true };
  const sobre = identidad.knowledge?.[0];
  return { tema, frase: `${NO_TENGO}${sobre ? ` Si quieres, te cuento sobre ${sobre.toLowerCase()}.` : ''}`, enFicha: false };
}

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
const NUM_PALABRAS = { uno: 1, una: 1, un: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciseis: 16, diecisiete: 17, dieciocho: 18, diecinueve: 19, veinte: 20, treinta: 30, cuarenta: 40, cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90, cien: 100, docena: 12, decada: 10, decadas: 20 };

/** Cifras de un texto (dígitos y números en palabras sencillos). */
export function cifras(texto) {
  const t = norm(texto);
  const out = new Set((t.match(/\d+/g) || []).map(Number));
  for (const w of t.match(/[a-zñ]+/g) || []) if (w in NUM_PALABRAS) out.add(NUM_PALABRAS[w]);
  return out;
}

const PRIMERA = pal(String.raw`yo|mi|mis|me|tengo|ten[ií]a|trabaj[eéo]|estudi[eéo]|nac[ií]|viv[ií]|vivo|llevo|empec[eé]|comenc[eé]|soy|fui|estuve|gan[eé]|me gradu[eé]|dediqu[eé]|he trabajado|he estudiado|he vivido|he \p{L}+(?:ado|ido)|hab[ií]a \p{L}+(?:ado|ido)|mi experiencia|mi carrera|\p{L}{3,}[ée]|\p{L}{3,}[ií]`);
const CONTEXTO_CIFRA = pal(String.raw`a[nñ]os?|edad|hijos?|empresas?|proyectos?|d[eé]cadas?|meses|premios?|idiomas|universidad|graduad|salario|sueldo|soles|d[oó]lares`);
const CONTEXTO_NOMBRE = pal(String.raw`nac[ií]|viv[ií]|vivo en|estudi[eé]|me gradu[eé]|universidad|trabaj[eé] en|trabajo en|empresa|compañ[ií]a|mi esposa|mi esposo|mis hijos|mi hij[oa]|premio`);

/** Lo permitido: ficha, identidad y la propia pregunta (repetir lo que dijo la persona no es inventar). */
export function permitidosDe(identidad, pregunta = '') {
  const textos = [identidad.name, identidad.surname, identidad.profession, String(identidad.age), identidad.biography, identidad.context, ...(identidad.knowledge || []), ...(identidad.facts || []).map((f) => f.text), pregunta];
  const todo = textos.filter(Boolean).join(' ');
  return { cifras: cifras(todo), texto: norm(todo) };
}

/**
 * ¿La frase afirma un dato personal que no está permitido? Devuelve {ok, motivo}.
 * Cifra: primera persona + cifra en contexto biográfico (años, hijos, empresas…) que no esté en la ficha.
 * Nombre propio: primera persona en contexto biográfico (nací, estudié, trabajé en…) + palabra con mayúscula que no
 * esté en la ficha (no cuenta la primera palabra de la frase).
 */
const HACE = pal(String.raw`hace \p{L}+ (?:a[nñ]os|d[eé]cadas?|meses)|hace \d+ (?:a[nñ]os|d[eé]cadas?|meses)`);

export function verificarFrase(frase, permitidos) {
  // «Hace cien años enseñando…», «Hace dos décadas, construí…» (medido): tiempo biográfico sin primera persona explícita
  if (HACE.test(frase)) for (const c of cifras(frase.match(HACE)[0])) if (!permitidos.cifras.has(c)) return { ok: false, motivo: `tiempo no está en la ficha (${c})` };
  if (!PRIMERA.test(frase)) return { ok: true };
  if (CONTEXTO_CIFRA.test(frase)) {
    for (const c of cifras(frase)) if (!permitidos.cifras.has(c) && c !== 1) return { ok: false, motivo: `cifra no está en la ficha (${c})` };
  }
  if (CONTEXTO_NOMBRE.test(frase)) {
    const palabras = frase.replace(/^[¿¡"«\s]+/, '').split(/\s+/).slice(1);
    for (const w of palabras) {
      const limpia = w.replace(/[^\p{L}\p{N}]/gu, '');
      if (limpia.length > 1 && /^\p{Lu}/u.test(limpia) && !permitidos.texto.includes(norm(limpia))) return { ok: false, motivo: `nombre propio no está en la ficha (${limpia})` };
    }
  }
  // Trayectoria: «trabajé en el sector de la salud» (medido en ficha-bench) no lleva cifras ni nombres propios.
  // Si lo que sigue a «trabajé/estudié/nací/viví en» no comparte ninguna palabra de contenido con la ficha, se rechaza.
  const t = norm(frase);
  const m = /(?:^|[^a-z])(trabaje|trabajaba|estudie|estudiaba|naci|vivi|vivia|me gradue) (?:en|como|de) ((?:\S+\s*){1,10})/.exec(t);
  if (m) {
    const GENERICAS = new Set(['empresa', 'empresas', 'proyecto', 'proyectos', 'trabajo', 'trabajos', 'personas', 'tiempo', 'donde']);
    const contenido = (m[2].match(/[a-zñ]{5,}/g) || []).filter((w) => !GENERICAS.has(w));
    const conocidas = contenido.filter((w) => permitidos.texto.includes(w.slice(0, 6))).length;
    // más de la mitad de lo que sigue debe estar en la ficha («…para una pequeña empresa local» no lo está; medido)
    if (contenido.length && conocidas / contenido.length < 0.5) return { ok: false, motivo: `trayectoria no está en la ficha (${m[2].trim()})` };
  }
  return { ok: true };
}

/** Bloque de la ficha para el prompt de sistema (compacto). */
export function fichaParaPrompt(identidad) {
  const f = identidad.facts || [];
  if (!f.length) return '';
  return `Tus datos (los ÚNICOS que puedes dar sobre ti; si te preguntan otro dato personal, responde «${NO_TENGO}»): ${f.map((x) => x.text).join(' ')}`;
}
