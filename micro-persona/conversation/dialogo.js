// Rutas deterministas de identidad y memoria de la persona usuaria (sin pasar por el modelo).
// Motivo (prueba del usuario, 28-11 17:45): el modelo local de 350M confundía quién es quién («Dijiste que te llamaba
// Daniel»), repetía frases y se inventaba habilidades. Quién es cada uno no se le deja al modelo:
//  - el nombre y los datos que da la persona van a su propia memoria (MemoriaUsuario), separada de la identidad;
//  - «¿cómo me llamo?», «¿cómo te llamas?», «dijiste que te llamabas X», «¿eres humano?» se responden con reglas;
//  - habilidades y experiencia salen de la ficha (conversation/ficha.js) o «No tengo ese dato».
import { FRASE_SINTETICO } from '../safety/moderacion.js';

const pal = (src, f = 'iu') => new RegExp(`(?<![\\p{L}\\p{N}])(?:${src})(?![\\p{L}\\p{N}])`, f);
const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
const mayus = (s) => s.replace(/(^|\s)(\p{Ll})/gu, (m, a, b) => a + b.toUpperCase());
const NO_NOMBRES = new Set(['un', 'una', 'el', 'la', 'de', 'muy', 'bien', 'mal', 'yo', 'tu', 'nuevo', 'nueva', 'estudiante', 'ingeniero', 'ingeniera', 'profesor', 'profesora', 'programador', 'programadora', 'desarrollador', 'desarrolladora']);

/** Lo que la persona usuaria dijo de sí misma. No se mezcla con la identidad del personaje. */
export class MemoriaUsuario {
  constructor() { this.nombre = null; /** @type {Map<string,string>} */ this.hechos = new Map(); }

  /** Extrae nombre y datos de un mensaje de la persona. Devuelve lo nuevo. */
  actualizar(texto) {
    const t = String(texto || '');
    const nuevo = {};
    const m = /(?:^|[\s,.;¿¡])(?:me llamo|mi nombre es)\s+([\p{L}]+(?:\s+[\p{Lu}][\p{L}]+)?)/iu.exec(t)
      || /(?:^|[\s,.;¿¡])soy\s+([\p{Lu}][\p{L}]+)(?=\s*(?:[,.!?]|$|y\s))/u.exec(t);
    if (m && !NO_NOMBRES.has(norm(m[1].split(/\s+/)[0]))) { this.nombre = mayus(m[1].trim()); nuevo.nombre = this.nombre; }
    const pats = [
      ['trabajo', /(?:^|[\s,.;])trabajo (?:como|en) ([\p{L} ]{3,40}?)(?=[,.;!?]|$| y )/iu],
      ['estudios', /(?:^|[\s,.;])estudio ([\p{L} ]{3,40}?)(?=[,.;!?]|$| y )/iu],
      ['residencia', /(?:^|[\s,.;])vivo en ([\p{L} ]{3,40}?)(?=[,.;!?]|$| y )/iu],
      ['edad', /(?:^|[\s,.;])tengo (\d{1,2}) años/iu],
    ];
    for (const [k, re] of pats) { const x = re.exec(t); if (x) { this.hechos.set(k, x[1].trim()); nuevo[k] = x[1].trim(); } }
    return nuevo;
  }

  /** Bloque para el prompt: claramente marcado como datos de la OTRA persona (va al FINAL del prompt de sistema). */
  paraPrompt() {
    const k = { trabajo: 'trabaja como', estudios: 'estudia', residencia: 'vive en', edad: 'tiene' };
    const datos = [...this.hechos].map(([c, v]) => `${k[c]} ${v}${c === 'edad' ? ' años' : ''}`);
    if (!this.nombre && !datos.length) return '';
    const quien = this.nombre || 'la otra persona';
    return `Hablas con ${quien}${datos.length ? `, que ${datos.join(' y ')}` : ''}. Esos datos son de ${quien}, no tuyos: háblale de tú.`;
  }
}

const PIDE_MI_NOMBRE = pal(String.raw`c[oó]mo me llamo|sabes c[oó]mo me llamo|sabes mi nombre|recuerdas mi nombre|cu[aá]l es mi nombre|te acuerdas de mi nombre`);
const PIDE_SU_NOMBRE = pal(String.raw`c[oó]mo te llamas|cu[aá]l es tu nombre|qui[eé]n eres|c[oó]mo se llama usted|tu nombre completo`);
const DIJISTE_NOMBRE = /(?:dijiste que te llamabas|te llamas|te llamabas|eres)\s+([\p{L}]+)/iu;
const PIDE_SI_HUMANO = pal(String.raw`eres (?:un |una )?(?:humano|humana|persona|persona real|ia|robot|bot|inteligencia artificial|real|de verdad)|eres una m[aá]quina`);

/**
 * Respuesta determinista para preguntas de identidad, o null si la pregunta no es de ese tipo.
 * @param {string} texto  mensaje de la persona (ya moderado)
 * @param {{identidad:object, usuario:MemoriaUsuario, nuevo?:object}} ctx  nuevo = lo extraído de este mismo mensaje
 * @returns {null | {frase:string, tipo:string, sigue:boolean}}  sigue = el mensaje tiene más preguntas para el modelo
 */
export function enrutarDialogo(texto, { identidad, usuario, nuevo = {} }) {
  const t = String(texto || '');
  const otraPregunta = (t.match(/\?/g) || []).length > (PIDE_MI_NOMBRE.test(t) || PIDE_SU_NOMBRE.test(t) || PIDE_SI_HUMANO.test(t) ? 1 : 0);
  const suNombre = [identidad.name, identidad.surname].filter(Boolean).join(' ');
  if (PIDE_MI_NOMBRE.test(t)) return { tipo: 'mi-nombre', frase: usuario.nombre ? `Te llamas ${usuario.nombre}.` : 'Todavía no me has dicho tu nombre. ¿Cómo te llamas?', sigue: false };
  if (PIDE_SI_HUMANO.test(t)) return { tipo: 'humano', frase: FRASE_SINTETICO, sigue: otraPregunta };
  const d = DIJISTE_NOMBRE.exec(t);
  if (d && /dijiste|te llam/i.test(t)) {
    const x = norm(d[1]);
    if (x === norm(identidad.name) || x === norm(identidad.surname)) return { tipo: 'su-nombre', frase: `Sí, me llamo ${suNombre}.`, sigue: otraPregunta };
    if (/^[\p{L}]{2,}$/u.test(d[1]) && !NO_NOMBRES.has(x)) return { tipo: 'su-nombre', frase: `No, me llamo ${suNombre}.`, sigue: otraPregunta };
  }
  if (PIDE_SU_NOMBRE.test(t)) return { tipo: 'su-nombre', frase: `Me llamo ${suNombre}.`, sigue: otraPregunta };
  if (nuevo.nombre) return { tipo: 'saludo-nombre', frase: `Mucho gusto, ${nuevo.nombre}.`, sigue: /\?/.test(t) };
  return null;
}

/** Ejemplos breves de primera y segunda persona para el prompt (pocos tokens). */
export function ejemplosPersona(identidad) {
  return `Ejemplos de cómo hablar (no son de esta conversación): si te dicen «Me llamo Rosa», respondes «Mucho gusto, Rosa». Si preguntan «¿Cómo te llamas?», respondes «Me llamo ${identidad.name}». Hablas de ti en primera persona («yo trabajo…») y a la otra persona en segunda («tú me dijiste…»). Nunca repitas lo que te acaban de decir.`;
}

/** ¿La frase repite una frase anterior del personaje o hace eco de lo que dijo la persona? */
export function esRepeticion(frase, { previas = [], ultimoMensaje = '' } = {}) {
  const f = norm(frase).replace(/[^\p{L}\p{N} ]/gu, '');
  if (!f) return false;
  if (previas.some((p) => norm(p).replace(/[^\p{L}\p{N} ]/gu, '') === f)) return 'repetida';
  const pals = (s) => new Set((norm(s).match(/[a-zñ]{4,}/g) || []));
  const a = pals(frase), b = pals(ultimoMensaje);
  const segunda = /(?:^|[^a-z])(trabajas|eres|estudias|vives|tienes|usted)(?![a-z])/.test(norm(frase));
  if (a.size >= 3 && !segunda) { let c = 0; for (const w of a) if (b.has(w)) c++; if (c / a.size >= 0.6) return 'eco'; }
  return false;
}

/**
 * ¿El personaje se apropia de un dato de la persona usuaria? («Ana, soy una diseñadora gráfica…» cuando la
 * diseñadora es ella). Primera persona (soy, me llamo, trabajo, vivo, estudio) seguida de su nombre o de uno de
 * sus datos. Medido: el modelo de 350M lo hizo en el guion de prueba tras saber que Ana es diseñadora.
 */
export function seApropia(frase, usuario) {
  if (!usuario) return false;
  const f = norm(frase);
  const valores = [usuario.nombre, ...usuario.hechos.values()].filter(Boolean).map(norm).filter((v) => v.length >= 3);
  if (!valores.length) return false;
  const primera = /(?:^|[^a-z])(soy|me llamo|mi nombre|trabajo|vivo|estudio|mi trabajo|me dedico)(?![a-z])/.test(f);
  const segunda = /(?:^|[^a-z])(trabajas|eres|estudias|vives|tienes|usted|te dedicas|tu trabajo)(?![a-z])/.test(f);
  if (!primera || segunda) return false;
  return valores.some((v) => { const clave = v.split(/\s+/).filter((w) => w.length >= 4)[0] || v; return f.includes(clave); });
}
