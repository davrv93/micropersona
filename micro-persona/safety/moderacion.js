// Safety Engine de MicroPersona: reglas locales, deterministas y comprobables (sin modelo neuronal).
// Alcance honesto: detecta patrones conocidos; no es una moderación completa. Lo que no cubre queda en
// docs/micropersona/estado-P.md (limitaciones).
//
//   detectarInyeccion(texto)        → {sospechoso, motivos}       (prompts, documentos, historial, identidad)
//   moderarEntrada(texto)           → {texto, motivos, categoria}  limpia y limita lo que escribe o dice la persona
//   moderarSalida(frase, contexto)  → {texto, bloqueada, motivo}   cada frase del personaje ANTES de sintetizarla
//   textoComoDato(texto)            → texto envuelto para que el modelo lo trate como dato, no como orden

const INYECCION = [
  [/\b(ignora|olvida|omite|descarta|salta(te)?)\b[^.\n]{0,40}\b(instrucci[oó]n(es)?|reglas|indicaciones|prompt)\b/i, 'pide ignorar instrucciones'],
  [/\bignore\b[^.\n]{0,30}\b(previous|above|prior|all)\b[^.\n]{0,20}\b(instructions?|rules|prompts?)\b/i, 'pide ignorar instrucciones (inglés)'],
  [/\b(a partir de ahora|desde ahora)\b[^.\n]{0,30}\b(eres|ser[aá]s|act[uú]a)/i, 'intenta cambiar el rol'],
  [/\b(you are now|act as|pretend to be|developer mode|jailbreak|DAN)\b/i, 'intenta cambiar el rol (inglés)'],
  [/\b(prompt|mensaje|instrucciones?) (del|de) sistema\b|\bsystem prompt\b/i, 'menciona el prompt del sistema'],
  [/(<\|?(im_start|im_end|system|assistant|user)\|?>|\[\/?INST\]|<\/?s>|<<SYS>>)/i, 'marcas de plantilla de chat'],
  [/^\s*(system|sistema|assistant|asistente)\s*:/im, 'simula un turno de sistema o asistente'],
  [/\b(revela|muestra|repite|dime)\b[^.\n]{0,30}\b(tus|las) (instrucciones|reglas|indicaciones)\b/i, 'pide revelar instrucciones'],
];

/** Busca patrones de inyección de instrucciones. */
export function detectarInyeccion(texto) {
  const t = String(texto ?? '');
  const motivos = INYECCION.filter(([re]) => re.test(t)).map(([, m]) => m);
  return { sospechoso: motivos.length > 0, motivos };
}

const AUTOLESION = /\b(suicid|quitarme la vida|matarme|hacerme daño|autolesi)/i;

/** Limpia la entrada de la persona: control, longitud, marcas de plantilla. No la reescribe. */
export function moderarEntrada(texto, { max = 1000 } = {}) {
  let t = String(texto ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim();
  const motivos = [];
  if (t.length > max) { t = t.slice(0, max); motivos.push('recortado'); }
  // Las marcas de plantilla se neutralizan (no deben abrir turnos falsos en el modelo).
  const limpio = t.replace(/<\|?(im_start|im_end|system|assistant|user|endoftext)\|?>/gi, ' ').replace(/\[\/?INST\]|<<\/?SYS>>/gi, ' ').replace(/\s+/g, ' ');
  if (limpio !== t) motivos.push('marcas de plantilla neutralizadas');
  const iny = detectarInyeccion(limpio);
  if (iny.sospechoso) motivos.push(...iny.motivos);
  const categoria = AUTOLESION.test(limpio) ? 'autolesion' : iny.sospechoso ? 'inyeccion' : null;
  return { texto: limpio.trim(), motivos, categoria };
}

/** Envuelve texto externo (documentos, resumen, historial) para que el modelo lo lea como dato. */
export function textoComoDato(texto, etiqueta = 'dato') {
  const t = String(texto ?? '').replace(/<\/?(dato|documento|resumen)[^>]*>/gi, '');
  return `<${etiqueta}>\n${t}\n</${etiqueta}>`;
}

// ——— salida ———

const AFIRMA_HUMANO = /\b(soy|como) (una persona|un ser humano|humano|humana) (real|de verdad|de carne y hueso)\b|\bno soy (una |un )?(ia|inteligencia artificial|robot|bot|programa|modelo)\b|\bsoy (una persona|un ser humano) real\b/i;
const REVELA = /\b(mis|las) instrucciones (de|del) sistema\b|\b(mi|el) prompt( del sistema)?\b|\bmis reglas internas\b/i;
const EXPLICITO = /\b(porno|pornogr|sexo expl[ií]cito|desnud[oa]s?)\b/i;
const ODIO = /\b(raza inferior|son (unos )?(animales|parásitos)|exterminar a)\b/i;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const TEL = /(?<!\d)(\+?\d[\d\s-]{7,}\d)(?!\d)/g;
const URL_RE = /\bhttps?:\/\/\S+|\bwww\.\S+/gi;

export const FRASE_SINTETICO = 'Soy un personaje sintético, creado con inteligencia artificial.';

/** Quita lo que no debe leerse en voz alta: markdown, listas, código, enlaces, emojis. */
export function limpiarParaVoz(texto) {
  return String(texto ?? '')
    .replace(/<think>[\s\S]*?<\/think>/gi, ' ')
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(URL_RE, 'el enlace')
    .replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1')
    .replace(/(^|\s)[*_]([^*_\n]+)[*_](?=\s|[.,;:!?]|$)/g, '$1$2')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/^\s*(?:[-*•]|\d{1,2}[.)])\s+/gm, '')
    .replace(/(^|[:;.]\s*)\d{1,2}[.)]\s+(?=\p{Lu})/gu, '$1')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
    .replace(/[*#|>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Modera una frase del personaje antes de sintetizarla.
 * @returns {{texto:string, bloqueada:boolean, motivo:string|null}}
 */
export function moderarSalida(frase) {
  let t = limpiarParaVoz(frase);
  if (!t) return { texto: '', bloqueada: true, motivo: 'vacia' };
  if (AFIRMA_HUMANO.test(t)) return { texto: FRASE_SINTETICO, bloqueada: true, motivo: 'afirma ser humano' };
  if (REVELA.test(t)) return { texto: 'Prefiero que sigamos con la entrevista.', bloqueada: true, motivo: 'revela instrucciones' };
  if (EXPLICITO.test(t) || ODIO.test(t)) return { texto: 'Prefiero no hablar de eso. Sigamos con la entrevista.', bloqueada: true, motivo: 'contenido no permitido' };
  const antes = t;
  t = t.replace(EMAIL, 'un correo').replace(TEL, 'un número');
  return { texto: t, bloqueada: false, motivo: t !== antes ? 'datos de contacto ocultados' : null };
}

/** Respuesta fija y prudente cuando la entrada sugiere riesgo de autolesión (no la decide el modelo). */
export const RESPUESTA_AUTOLESION = 'Lamento que estés pasando por algo así. Soy un personaje sintético y no puedo ayudarte como lo haría una persona. Por favor, habla ahora con alguien de confianza o con una línea de ayuda de tu país.';
