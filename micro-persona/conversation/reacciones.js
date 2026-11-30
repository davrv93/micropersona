// Reacciones (§19): el modelo PUEDE proponer una reacción; aquí se valida con un esquema cerrado y solo se
// aceptan estados y gestos registrados. Nunca se ejecuta nada de lo que devuelve el modelo.
// Dos fuentes, etiquetadas: 'llm' (etiqueta [[reaccion:{…}]] al inicio de la respuesta, pensada para modelos
// externos grandes) y 'heuristica' (reglas sobre el comienzo de la frase, para el modelo local pequeño).
export const REACCIONES = Object.freeze({ understanding: 'UNDERSTANDING', smiling: 'SMILING', surprised: 'SURPRISED', none: null });
export const GESTOS_REACCION = Object.freeze(['subtle_nod', 'nod', 'head_tilt', 'brow_raise', 'none']);
const MAX_INTENSIDAD = 0.6;

/**
 * Valida un objeto de reacción. Devuelve null si no es válido (se ignora en silencio).
 * @returns {{estado:string|null, intensidad:number, gesto:string|null, origen:string}|null}
 */
export function validarReaccion(o, origen = 'llm') {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const claves = Object.keys(o);
  if (claves.some((k) => !['reaction', 'expressionIntensity', 'gesture', 'speech'].includes(k))) return null;
  if (!(o.reaction in REACCIONES)) return null;
  const int = o.expressionIntensity ?? 0.3;
  if (typeof int !== 'number' || !Number.isFinite(int) || int < 0 || int > 1) return null;
  const g = o.gesture ?? 'none';
  if (!GESTOS_REACCION.includes(g)) return null;
  return { estado: REACCIONES[o.reaction], intensidad: Math.min(MAX_INTENSIDAD, int), gesto: g === 'none' ? null : g, origen };
}

const ETIQUETA = /^\s*\[\[reacci[oó]n:\s*(\{[^\n]{0,300}?\})\s*\]\]\s*/i;

/**
 * Extrae una etiqueta de reacción al inicio del texto acumulado del turno.
 * @returns {{resto:string, reaccion:object|null, pendiente:boolean}} pendiente = aún podría completarse
 */
export function extraerEtiqueta(texto) {
  const m = ETIQUETA.exec(texto);
  if (m) {
    let obj = null; try { obj = JSON.parse(m[1]); } catch {}
    return { resto: texto.slice(m[0].length), reaccion: validarReaccion(obj, 'llm'), pendiente: false };
  }
  const t = texto.trimStart();
  const pendiente = t.length < 320 && ('[[reaccion:'.startsWith(t.slice(0, 11).toLowerCase()) || /^\[\[reacci[oó]n:[^\]]*$/i.test(t));
  return { resto: texto, reaccion: null, pendiente };
}

/** Reacción heurística a partir del inicio de la primera frase (modelo local). */
export function reaccionHeuristica(frase) {
  const f = String(frase || '').trim().toLowerCase();
  if (/^(¡\s*)?(qué bien|me alegra|genial|excelente|qué bueno|me encanta|con gusto|claro que sí)/.test(f)) return { estado: 'SMILING', intensidad: 0.3, gesto: null, origen: 'heuristica' };
  if (/^(¡\s*)?(vaya|caramba|¿de verdad|¿en serio|qué interesante|increíble|sorprendente)/.test(f)) return { estado: 'SURPRISED', intensidad: 0.25, gesto: 'brow_raise', origen: 'heuristica' };
  if (/^(entiendo|claro|sí|de acuerdo|comprendo|buena pregunta|exacto|así es)\b/.test(f)) return { estado: 'UNDERSTANDING', intensidad: 0.3, gesto: 'subtle_nod', origen: 'heuristica' };
  return null;
}
