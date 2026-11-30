// Identity Engine: esquema estricto de la identidad de un personaje SINTÉTICO.
// Validación sin dependencias: tipos, rangos, enumeraciones y claves desconocidas rechazadas en todos los niveles.
//   const { ok, errores, identidad } = validarIdentidad(obj);
//   const id = crearIdentidad({ name: 'Daniel', profession: 'Ingeniero de software', … });  // completa y valida
import { detectarInyeccion } from '../safety/moderacion.js';
import { TEMAS_FICHA } from '../conversation/ficha.js';

export const ESQUEMA_IDENTIDAD = 'micropersona/identity@1';

/** Voces reales disponibles: Kokoro-82M v1.0 en español (pesos Apache-2.0). Mismo contrato de motor de voz. */
export const VOCES = Object.freeze({
  em_alex: { provider: 'kokoro', language: 'es', genero: 'm', nombre: 'Alex (voz masculina sintética)', licencia: 'Kokoro-82M: Apache-2.0' },
  em_santa: { provider: 'kokoro', language: 'es', genero: 'm', nombre: 'Santa (voz masculina sintética)', licencia: 'Kokoro-82M: Apache-2.0' },
  ef_dora: { provider: 'kokoro', language: 'es', genero: 'f', nombre: 'Dora (voz femenina sintética)', licencia: 'Kokoro-82M: Apache-2.0' },
});

export const MODOS_ENTREVISTA = Object.freeze({
  libre: 'Conversación libre',
  profesional: 'Entrevista profesional',
  laboral: 'Entrevista laboral simulada',
  educativa: 'Entrevista educativa',
  tutoria: 'Tutoría académica',
  examen: 'Examen oral',
  debate: 'Debate',
  historica: 'Personaje histórico (simulación)',
  atencion: 'Atención al cliente',
});

const S = (min, max) => ({ t: 'string', min, max });
const N = (min, max, entero = false) => ({ t: 'number', min, max, entero });
const L = (item, max) => ({ t: 'list', item, max });
const O = (campos, opcionales = []) => ({ t: 'object', campos, opcionales: new Set(opcionales) });
const E = (valores) => ({ t: 'enum', valores });
const NUL = (esq) => ({ t: 'nullable', esq });

const RUBRICA = O({
  escala: N(1, 10, true),
  criterios: L(O({ id: { t: 'string', min: 1, max: 30, re: /^[a-z0-9-]+$/ }, nombre: S(1, 60), descripcion: S(0, 300), peso: N(0, 1) }, ['descripcion', 'peso']), 8),
});

export const ESQUEMA = O({
  schema: E([ESQUEMA_IDENTIDAD]),
  id: { t: 'string', min: 3, max: 40, re: /^[a-z0-9-]+$/ },
  name: S(1, 40),
  surname: S(0, 60),
  synthetic: E([true]),
  age: N(18, 90, true),
  profession: S(1, 80),
  biography: S(0, 1200),
  personality: O({ formality: N(0, 1), friendliness: N(0, 1), humor: N(0, 1), verbosity: N(0, 1) }),
  style: S(0, 200),
  knowledge: L(S(1, 80), 12),
  context: S(0, 600),
  goals: L(S(1, 160), 6),
  limitations: L(S(1, 160), 8),
  language: E(['es']),
  appearance: O({ model: E(['MobileStyleGAN', 'importada']), seed: NUL(N(0, 4294967295, true)), psi: NUL(N(0, 1)), portrait: E(['portrait.webp']), latent: NUL(E(['latent.bin'])) }),
  voice: O({ language: E(['es']), provider: E(['kokoro']), voiceId: E(Object.keys(VOCES)), speed: N(0.8, 1.25) }),
  facts: L(O({ topic: E(Object.keys(TEMAS_FICHA)), text: S(1, 300) }), 16),
  motion: O({ seed: N(0, 4294967295, true), intensity: N(0.3, 1.2) }),
  interview: O({ mode: E(Object.keys(MODOS_ENTREVISTA)), role: E(['entrevistado', 'entrevistador']), topic: S(0, 200), difficulty: E(['basica', 'media', 'alta']), minutes: N(1, 90, true), openingQuestions: L(S(1, 200), 6), rubric: NUL(RUBRICA) }, ['topic', 'difficulty', 'minutes', 'openingQuestions', 'rubric']),
  created: { t: 'string', min: 10, max: 40, re: /^\d{4}-\d{2}-\d{2}T/ },
}, ['surname', 'biography', 'style', 'context', 'goals', 'limitations', 'motion', 'interview', 'created', 'facts']);

function validar(esq, v, ruta, errores) {
  const err = (m) => errores.push(`${ruta || 'identidad'}: ${m}`);
  switch (esq.t) {
    case 'nullable': if (v === null) return; return validar(esq.esq, v, ruta, errores);
    case 'string':
      if (typeof v !== 'string') return err('debe ser texto');
      if (v.length < esq.min || v.length > esq.max) return err(`debe tener entre ${esq.min} y ${esq.max} caracteres`);
      if (esq.re && !esq.re.test(v)) return err('formato no válido');
      if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(v)) return err('contiene caracteres de control');
      return;
    case 'number':
      if (typeof v !== 'number' || !Number.isFinite(v)) return err('debe ser un número');
      if (esq.entero && !Number.isInteger(v)) return err('debe ser un entero');
      if (v < esq.min || v > esq.max) return err(`debe estar entre ${esq.min} y ${esq.max}`);
      return;
    case 'enum':
      if (!esq.valores.includes(v)) return err(`valor no permitido (${JSON.stringify(v)})`);
      return;
    case 'list':
      if (!Array.isArray(v)) return err('debe ser una lista');
      if (v.length > esq.max) return err(`como máximo ${esq.max} elementos`);
      v.forEach((x, i) => validar(esq.item, x, `${ruta}[${i}]`, errores));
      return;
    case 'object': {
      if (!v || typeof v !== 'object' || Array.isArray(v)) return err('debe ser un objeto');
      for (const k of Object.keys(v)) if (!(k in esq.campos)) err(`campo desconocido «${k}»`);
      for (const [k, sub] of Object.entries(esq.campos)) {
        if (!(k in v) || v[k] === undefined) { if (!esq.opcionales.has(k)) err(`falta «${k}»`); continue; }
        validar(sub, v[k], ruta ? `${ruta}.${k}` : k, errores);
      }
      return;
    }
    default: err('esquema interno no válido');
  }
}

/** Valida una identidad. No modifica el objeto. `avisos`: posibles instrucciones incrustadas en los textos. */
export function validarIdentidad(obj) {
  const errores = [];
  validar(ESQUEMA, obj, '', errores);
  const avisos = [];
  if (!errores.length) {
    const textos = [obj.name, obj.surname, obj.profession, obj.biography, obj.style, obj.context, ...(obj.knowledge || []), ...(obj.goals || []), ...(obj.limitations || []), ...(obj.facts || []).map((f) => f.text), obj.interview?.topic].filter(Boolean);
    for (const t of textos) { const r = detectarInyeccion(t); if (r.sospechoso) avisos.push(`Texto con aspecto de instrucción para la IA: «${t.slice(0, 60)}»`); }
  }
  return { ok: errores.length === 0, errores, avisos, identidad: errores.length ? null : obj };
}

const r2 = (x) => Math.round(x * 100) / 100;

/** Crea una identidad completa a partir de campos parciales y la valida (lanza si no es válida). */
export function crearIdentidad(p = {}) {
  const id = p.id || `persona-${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
  const ident = {
    schema: ESQUEMA_IDENTIDAD,
    id,
    name: (p.name || '').trim(),
    surname: (p.surname || '').trim(),
    synthetic: true,
    age: p.age ?? 35,
    profession: (p.profession || '').trim(),
    biography: (p.biography || '').trim(),
    personality: {
      formality: r2(p.personality?.formality ?? 0.6), friendliness: r2(p.personality?.friendliness ?? 0.7),
      humor: r2(p.personality?.humor ?? 0.2), verbosity: r2(p.personality?.verbosity ?? 0.4),
    },
    style: (p.style || '').trim(),
    knowledge: (p.knowledge || []).map((s) => String(s).trim()).filter(Boolean),
    context: (p.context || '').trim(),
    goals: (p.goals || []).map((s) => String(s).trim()).filter(Boolean),
    limitations: (p.limitations || []).map((s) => String(s).trim()).filter(Boolean),
    language: 'es',
    appearance: { model: p.appearance?.model || 'MobileStyleGAN', seed: p.appearance?.seed ?? null, psi: p.appearance?.psi ?? null, portrait: 'portrait.webp', latent: p.appearance?.latent ?? null },
    voice: { language: 'es', provider: 'kokoro', voiceId: p.voice?.voiceId || 'em_alex', speed: p.voice?.speed ?? 1 },
    facts: (p.facts || []).map((f) => ({ topic: f.topic, text: String(f.text).trim() })).filter((f) => f.text),
    motion: { seed: p.motion?.seed ?? (hash32(id) >>> 0), intensity: p.motion?.intensity ?? 0.8 },
    interview: { mode: 'libre', role: 'entrevistado', ...(p.interview || {}) },
    created: p.created || new Date().toISOString(),
  };
  if (!ident.interview.rubric) delete ident.interview.rubric;
  const v = validarIdentidad(ident);
  if (!v.ok) { const e = new Error(`Identidad no válida: ${v.errores.join('; ')}`); e.errores = v.errores; throw e; }
  return ident;
}

/** Nombre visible: «Daniel Herrera». */
export const nombreCompleto = (i) => [i.name, i.surname].filter(Boolean).join(' ');

/** FNV-1a de 32 bits (semillas reproducibles a partir de un texto). */
export function hash32(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
