// Evaluación con rúbrica: solo texto, puntuación validada y evidencia que debe ser cita literal.
//   node --test micro-persona/tests/unit/evaluacion.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { citaVerificada, leerSalida, evaluarConRubrica } from '../../conversation/evaluacion.js';

const turnos = [
  { rol: 'assistant', texto: '¿Qué es la fotosíntesis?' },
  { rol: 'user', texto: 'Es el proceso con el que las plantas usan la luz del sol, el agua y el dióxido de carbono para producir glucosa y oxígeno.' },
];
const rubrica = { escala: 4, criterios: [{ id: 'concepto', nombre: 'Concepto' }, { id: 'precision', nombre: 'Precisión' }, { id: 'justificacion', nombre: 'Justificación' }] };

test('cita literal verificada (sin tildes ni mayúsculas) y cita inventada rechazada', () => {
  const p = turnos[1].texto;
  assert.ok(citaVerificada('las plantas usan la luz del sol', p));
  assert.ok(citaVerificada('PRODUCIR GLUCOSA Y OXIGENO', p));
  assert.ok(!citaVerificada('la clorofila absorbe la luz roja', p));
  assert.ok(!citaVerificada('sol', p), 'una palabra suelta no es evidencia');
});

test('salida: puntos fuera de escala o sin formato → null', () => {
  assert.deepEqual(leerSalida('PUNTOS: 3\nEVIDENCIA: "usan la luz del sol"\nCOMENTARIO: Bien.', 4), { puntos: 3, evidencia: 'usan la luz del sol', comentario: 'Bien.' });
  assert.equal(leerSalida('PUNTOS: 9', 4).puntos, null);
  assert.equal(leerSalida('Le doy un tres', 4).puntos, null);
});

test('evaluación: solo cuenta lo que tiene evidencia real; el total es la media ponderada', async () => {
  const respuestas = {
    'eval-concepto': 'PUNTOS: 4\nEVIDENCIA: "usan la luz del sol, el agua y el dióxido de carbono"\nCOMENTARIO: Claro.',
    'eval-precision': 'PUNTOS: 3\nEVIDENCIA: "la clorofila de los cloroplastos"\nCOMENTARIO: Inventa la cita.',
    'eval-justificacion': 'No sé evaluar esto.',
  };
  const resolver = { etiqueta: 'prueba', async *stream({ turnId }) { yield { type: 'token', text: respuestas[turnId] }; yield { type: 'done', stats: {} }; } };
  const r = await evaluarConRubrica({ rubrica, turnos, resolver, tema: 'fotosíntesis' });
  assert.deepEqual(r.criterios.map((c) => c.estado), ['con-evidencia', 'evidencia-elegida-por-el-sistema', 'formato-no-valido']);
  assert.equal(r.criterios[1].citaDelModelo, 'la clorofila de los cloroplastos', 'la cita inventada se guarda aparte');
  assert.match(r.criterios[1].evidencia, /plantas usan la luz/, 'evidencia = respuesta real de la persona');
  assert.equal(r.total, 3.5); assert.equal(r.evaluados, 2);
  assert.match(r.aviso, /Revísalo/);
});

test('una paráfrasis del examinador que comparte 4 palabras con la estudiante NO cuenta como cita', () => {
  const p = 'Es el proceso con el que las plantas usan la luz del sol, el agua y el dióxido de carbono para producir glucosa y oxígeno.';
  assert.ok(!citaVerificada('La luz solar proporciona la energía necesaria para que las plantas conviertan el dióxido de carbono y el agua en glucosa', p));
});
