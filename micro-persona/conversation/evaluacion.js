// Modo educativo (§23): evaluación con RÚBRICA EXPLÍCITA, solo a partir del TEXTO de la entrevista.
// Nunca se infieren conocimientos por expresiones faciales, tono, voz o apariencia: este módulo no recibe nada
// de eso. Cada criterio se evalúa por separado con un formato fijo; la puntuación se valida (entero en la escala)
// y la evidencia debe ser una cita literal de lo que dijo la persona (si no aparece en la transcripción, se
// descarta y el criterio queda «sin evidencia»). El resultado es un BORRADOR para que lo revise un docente.

const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();

/**
 * ¿La cita sale de lo que dijo la persona? Vale si, normalizada, es un fragmento literal de su texto, o si al menos
 * el 70 % de sus grupos de 4 palabras aparecen en él. (Medido: con solo 4 palabras en común, una paráfrasis del
 * examinador pasaba por cita de la estudiante.)
 */
export function citaVerificada(cita, textoPersona) {
  const c = norm(cita), t = norm(textoPersona);
  if (!c || c.split(' ').length < 2) return false;
  if (t.includes(c)) return true;
  const w = c.split(' ');
  if (w.length < 4) return false;
  let si = 0, n = 0;
  for (let i = 0; i + 4 <= w.length; i++) { n++; if (t.includes(w.slice(i, i + 4).join(' '))) si++; }
  return si / n >= 0.7;
}

/** La respuesta de la persona que más palabras de contenido comparte con el criterio. */
export function respuestaMasCercana(criterio, turnos) {
  const pals = (t) => new Set((norm(t).match(/[a-zñ]{5,}/g) || []));
  const c = pals(`${criterio.nombre} ${criterio.descripcion || ''}`);
  let mejor = null, max = -1;
  for (const t of turnos.filter((x) => x.rol === 'user')) { let k = 0; for (const w of pals(t.texto)) if (c.has(w)) k++; if (k > max) { max = k; mejor = t.texto; } }
  return mejor;
}

/** Interpreta la salida «PUNTOS: n / EVIDENCIA: "…" / COMENTARIO: …». */
export function leerSalida(texto, escala) {
  const p = /PUNTOS?\s*:\s*(\d{1,2})/i.exec(texto);
  const e = /EVIDENCIA\s*:\s*[«"“]?([^\n»"”]{3,300})[»"”]?/i.exec(texto);
  const c = /COMENTARIO\s*:\s*([^\n]{3,400})/i.exec(texto);
  const puntos = p ? Number(p[1]) : null;
  return { puntos: puntos != null && puntos >= 0 && puntos <= escala ? puntos : null, evidencia: e ? e[1].trim() : null, comentario: c ? c[1].trim() : null };
}

/**
 * @param {{rubrica:{escala:number, criterios:{id:string,nombre:string,descripcion?:string,peso?:number}[]}, turnos:{rol:string,texto:string}[], resolver:any, tema?:string, signal?:AbortSignal}} p
 */
export async function evaluarConRubrica({ rubrica, turnos, resolver, tema = '', signal }) {
  const persona = turnos.filter((t) => t.rol === 'user').map((t) => t.texto).join('\n');
  // Solo las respuestas de la persona: así las citas no pueden salir de lo que dijo el personaje.
  const transcripcion = turnos.filter((t) => t.rol === 'user').map((t, i) => `Respuesta ${i + 1}: ${t.texto}`).join('\n').slice(-3000);
  const resultados = [];
  for (const cr of rubrica.criterios) {
    if (signal?.aborted) break;
    const messages = [
      { role: 'system', content: `Evalúas una respuesta oral transcrita con una rúbrica. Usa SOLO las respuestas transcritas del estudiante. No juzgues voz, tono, rostro ni apariencia. Responde exactamente en tres líneas:\nPUNTOS: <entero de 0 a ${rubrica.escala}>\nEVIDENCIA: "<cita literal copiada de una respuesta>"\nCOMENTARIO: <una frase de retroalimentación>` },
      { role: 'user', content: `Tema: ${tema || 'general'}\nCriterio: ${cr.nombre}${cr.descripcion ? ` — ${cr.descripcion}` : ''}\nEscala: 0 (no lo cumple) a ${rubrica.escala} (lo cumple por completo)\n<dato>\n${transcripcion}\n</dato>` },
    ];
    let texto = '';
    try {
      for await (const ev of resolver.stream({ messages, maxTokens: 120, temperature: 0.1, signal, turnId: `eval-${cr.id}` })) if (ev.type === 'token') texto += ev.text;
    } catch (e) { resultados.push({ id: cr.id, nombre: cr.nombre, puntos: null, evidencia: null, comentario: null, estado: 'error', detalle: e.message }); continue; }
    const s = leerSalida(texto, rubrica.escala);
    const verificada = s.evidencia ? citaVerificada(s.evidencia, persona) : false;
    // Medido (rubrica-bench): el modelo de 350M puntúa con sentido (buena 4/3/4, parcial 3/0/0, mala 0/0/0) pero
    // inventa la cita. Si la cita no está en lo que dijo la persona, la evidencia la elige el sistema: la
    // respuesta de la persona que más palabras comparte con el criterio (etiquetado como tal).
    const elegida = !verificada && s.puntos != null ? respuestaMasCercana(cr, turnos) : null;
    resultados.push({
      id: cr.id, nombre: cr.nombre, peso: cr.peso ?? 1,
      puntos: s.puntos,
      evidencia: verificada ? s.evidencia : elegida,
      citaDelModelo: verificada ? null : s.evidencia,
      comentario: s.comentario,
      estado: s.puntos == null ? 'formato-no-valido' : verificada ? 'con-evidencia' : 'evidencia-elegida-por-el-sistema',
      bruto: texto.slice(0, 400),
    });
  }
  const validos = resultados.filter((r) => r.puntos != null);
  const pesoTotal = validos.reduce((a, r) => a + r.peso, 0);
  return {
    escala: rubrica.escala,
    criterios: resultados,
    total: pesoTotal ? +(validos.reduce((a, r) => a + r.puntos * r.peso, 0) / pesoTotal).toFixed(2) : null,
    evaluados: validos.length,
    proveedor: resolver.etiqueta,
    aviso: 'Borrador generado por IA a partir del texto. Revísalo antes de usarlo; no reemplaza a un docente.',
  };
}
