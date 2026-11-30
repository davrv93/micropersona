// Análisis de sentimiento por léxico (sin modelo, en español): decide la EMOCIÓN que muestra el rostro en el turno.
// Dos lecturas:
//  - lo que dijo la persona: si cuenta algo bueno, la persona sintética se alegra con ella; si cuenta miedo, nervios
//    o un problema, se preocupa (empatía); si cuenta algo inesperado, se sorprende;
//  - el comienzo de la respuesta: «¡Qué bien!», «Me alegra», «Lo siento», «¡Vaya!»… confirma o corrige la anterior.
// Devuelve { emocion: 'alegria'|'preocupacion'|'sorpresa'|'interes', intensidad: 0..1, origen } o null.
// Nombres cerrados (EMOCIONES del mezclador); nunca se ejecuta nada del texto.

const normal = (t) => String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');

const LEXICO = {
  preocupacion: [
    /\bnervios[oa]s?\b/, /\bmiedo\b/, /\btemo\b/, /\bpreocupad[oa]s?\b/, /\bme preocupa\b/, /\bansios[oa]s?\b/, /\bansiedad\b/,
    /\bestresad[oa]s?\b/, /\btriste\b/, /\bfallar\b/, /\bfracas/, /\bno (me )?(fue|salio) bien\b/, /\bme fue mal\b/, /\bdificil\b/,
    /\bno se (que|como)\b/, /\bperdi\b/, /\bdesaprob/, /\bjalad[oa]\b/, /\bno me aceptaron\b/, /\bme rechazaron\b/, /\binsegur[oa]\b/,
    /\bme da (verguenza|pena)\b/, /\bme cuesta\b/, /\bagobiad[oa]\b/, /\bcansad[oa]\b/,
  ],
  alegria: [
    /\bfeliz\b/, /\bcontent[oa]\b/, /\bme aceptaron\b/, /\bingrese\b/, /\baprobe\b/, /\bgane\b/, /\blogre\b/, /\bme alegra\b/,
    /\bemocionad[oa]\b/, /\bgenial\b/, /\bexcelente\b/, /\bincreible\b/, /\bgracias\b/, /\bme encanta\b/, /\bmuy bien\b/,
    /\bbuenas noticias\b/, /\bpor fin\b/, /\bmi primer (trabajo|empleo|dia)\b/, /\bme contrataron\b/, /\bfelicidades\b/,
  ],
  sorpresa: [/\bno lo (puedo )?creo\b/, /\bde repente\b/, /\bsin esperarlo\b/, /\bnunca imagine\b/, /\bsorpresa\b/],
};

const RESPUESTA = [
  [/^[¡!\s]*(lo siento|lamento|entiendo (que|tu|como)|es normal (sentir|estar)|no te preocupes|tranquil[oa]|animo)\b/, 'preocupacion', 0.75],
  [/^[¡!\s]*(que bien|que bueno|me alegra|genial|excelente|felicidades|enhorabuena|que emocionante|claro que si|me encanta|hola)\b/, 'alegria', 0.8],
  [/^[¡!\s]*(vaya|caramba|wow|increible|¿de verdad|¿en serio|que sorpresa)\b/, 'sorpresa', 0.7],
  [/^[¡!\s]*(buena pregunta|interesante|que interesante|claro|por supuesto)\b/, 'interes', 0.7],
];

/** Emoción a partir de lo que dijo la persona. */
export function sentimientoUsuario(texto) {
  const t = normal(texto);
  if (!t.trim()) return null;
  const cuenta = (lista) => lista.reduce((n, re) => n + (re.test(t) ? 1 : 0), 0);
  const neg = cuenta(LEXICO.preocupacion), pos = cuenta(LEXICO.alegria), sor = cuenta(LEXICO.sorpresa);
  // «pero tengo miedo» después de una buena noticia: manda lo último que se dijo
  if (neg && pos) {
    const ultimo = (lista) => Math.max(...lista.map((re) => { const m = t.match(new RegExp(re.source, 'g')); return m ? t.lastIndexOf(m[m.length - 1]) : -1; }));
    return ultimo(LEXICO.preocupacion) > ultimo(LEXICO.alegria)
      ? { emocion: 'preocupacion', intensidad: Math.min(1, 0.7 + 0.1 * neg), origen: 'usuario' }
      : { emocion: 'alegria', intensidad: Math.min(1, 0.75 + 0.1 * pos), origen: 'usuario' };
  }
  if (neg) return { emocion: 'preocupacion', intensidad: Math.min(1, 0.7 + 0.1 * neg), origen: 'usuario' };
  if (pos) return { emocion: 'alegria', intensidad: Math.min(1, 0.75 + 0.1 * pos), origen: 'usuario' };
  if (sor) return { emocion: 'sorpresa', intensidad: 0.7, origen: 'usuario' };
  if (/\?\s*$/.test(t)) return { emocion: 'interes', intensidad: 0.6, origen: 'usuario' };
  return null;
}

/** Emoción a partir del comienzo de la primera frase de la respuesta. */
export function sentimientoRespuesta(frase) {
  const t = normal(frase).trim();
  for (const [re, emocion, intensidad] of RESPUESTA) if (re.test(t)) return { emocion, intensidad, origen: 'respuesta' };
  return null;
}
