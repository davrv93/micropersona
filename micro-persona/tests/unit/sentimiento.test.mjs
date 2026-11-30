import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sentimientoUsuario, sentimientoRespuesta } from '../../conversation/sentimiento.js';
import { MezcladorMovimiento, EMOCIONES } from '../../animation/motion-mixer.js';

test('sentimiento de la persona: alegría, preocupación (gana lo último dicho), sorpresa, interés', () => {
  assert.equal(sentimientoUsuario('¡Daniel, me aceptaron en la universidad! Estoy muy feliz.').emocion, 'alegria');
  assert.equal(sentimientoUsuario('Pero estoy nervioso, tengo miedo de fallar en mi primera entrevista.').emocion, 'preocupacion');
  assert.equal(sentimientoUsuario('Me aceptaron, pero tengo miedo de no estar a la altura').emocion, 'preocupacion');
  assert.equal(sentimientoUsuario('Tengo miedo, pero al final me aceptaron y estoy feliz').emocion, 'alegria');
  assert.equal(sentimientoUsuario('¿Qué debo decir para causar una buena impresión?').emocion, 'interes');
  assert.equal(sentimientoUsuario(''), null);
});

test('sentimiento de la respuesta por su comienzo', () => {
  assert.equal(sentimientoRespuesta('¡Qué emocionante es el camino que tienes por delante!').emocion, 'alegria');
  assert.equal(sentimientoRespuesta('Es normal sentir nervios antes de una entrevista.').emocion, 'preocupacion');
  assert.equal(sentimientoRespuesta('¡Vaya, eso no lo esperaba!').emocion, 'sorpresa');
  assert.equal(sentimientoRespuesta('La entrevista dura media hora.'), null);
});

test('la emoción se ve también mientras habla y se apaga sola', () => {
  const m = new MezcladorMovimiento({ seed: 3 });
  m.setPerfil('SPEAKING', 0);
  let p; for (let ms = 0; ms <= 1500; ms += 33) p = m.paso(ms);
  const sin = p.smile;
  m.setEmocion('alegria', 1, 1500, 3000);
  for (let ms = 1533; ms <= 3000; ms += 33) p = m.paso(ms);
  assert.ok(p.smile > sin + 0.4, `sonrisa ${p.smile} vs ${sin}`);
  m.setEmocion('preocupacion', 1, 3000, 3000);
  for (let ms = 3033; ms <= 4500; ms += 33) p = m.paso(ms);
  assert.ok(p.browInnerUp > 0.45 && p.frown > 0.25, JSON.stringify({ b: p.browInnerUp, f: p.frown }));
  for (let ms = 4533; ms <= 8000; ms += 33) p = m.paso(ms);
  assert.ok(p.frown < 0.01 && m.emocion === null);
  assert.equal(m.setEmocion('furia', 1, 8000), false); // solo nombres registrados
  assert.deepEqual(Object.keys(EMOCIONES).sort(), ['alegria', 'interes', 'preocupacion', 'sorpresa']);
});
