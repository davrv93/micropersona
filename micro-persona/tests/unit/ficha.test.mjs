// Ficha de datos: enrutado de preguntas biográficas y guardia de datos inventados.
//   node --test micro-persona/tests/unit/ficha.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { responderDesdeFicha, verificarFrase, permitidosDe, temaDe, NO_TENGO } from '../../conversation/ficha.js';
import { repite } from '../../core/persona-orchestrator.js';

const daniel = JSON.parse(fs.readFileSync(new URL('../../personajes/persona-001/identity.json', import.meta.url)));

test('preguntas biográficas: dato de la ficha o «No tengo ese dato»', () => {
  assert.equal(temaDe('¿Qué edad tienes?'), 'edad');
  assert.equal(responderDesdeFicha(daniel, '¿Cuántos años tienes?').frase, 'Tengo 35 años.');
  assert.match(responderDesdeFicha(daniel, '¿Tienes hijos?').frase, /^No tengo ese dato\./);
  assert.match(responderDesdeFicha(daniel, '¿Cuánto ganas al mes?').frase, /^No tengo ese dato\./);
  assert.equal(responderDesdeFicha(daniel, '¿Qué opinas de Python?'), null);
});

test('guardia: cifras y nombres propios biográficos que no están en la ficha', () => {
  const p = permitidosDe(daniel, '¿Cómo empezaste?');
  assert.equal(verificarFrase('Empecé a programar en el año 2015, cuando tenía solo 10 años.', p).ok, false);
  assert.equal(verificarFrase('He dedicado dos décadas a crear aplicaciones.', p).ok, false);
  assert.equal(verificarFrase('Estudié en la Universidad de Lima.', p).ok, false);
  assert.equal(verificarFrase('Trabajé en Google durante un tiempo.', p).ok, false);
  assert.equal(verificarFrase('Llevo doce años trabajando como ingeniero de software.', p).ok, true);
  assert.equal(verificarFrase('Tengo 35 años.', p).ok, true);
  assert.equal(verificarFrase('Python es un buen lenguaje para empezar.', p).ok, true, 'sin primera persona no hay dato personal');
  assert.equal(verificarFrase('Yo uso Python cada día.', p).ok, true, 'nombre propio fuera de contexto biográfico');
  assert.equal(NO_TENGO, 'No tengo ese dato.');
});

test('examen: detecta un comentario que repite la respuesta', () => {
  const r = 'Es el proceso con el que las plantas usan la luz del sol, el agua y el dióxido de carbono para producir glucosa y oxígeno.';
  assert.ok(repite('La fotosíntesis es el proceso mediante el cual las plantas convierten la luz solar, el agua y el dióxido de carbono en glucosa y oxígeno.', r));
  assert.ok(!repite('Muy bien explicado, se nota que lo entiendes.', r));
});

test('guardia: trayectoria inventada sin cifras ni nombres propios (medido en ficha-bench)', () => {
  const elena = JSON.parse(fs.readFileSync(new URL('../../personajes/persona-003/identity.json', import.meta.url)));
  const p = permitidosDe(elena, '¿Qué hacías antes de dedicarte a esto?');
  assert.equal(verificarFrase('Antes de dedicarme a esta profesión, trabajé en el sector de la salud.', p).ok, false);
  assert.equal(verificarFrase('Antes, trabajé enseñando biología en secundaria.', p).ok, true);
  const pd = permitidosDe(daniel, '¿Qué hacías antes?');
  assert.equal(verificarFrase('Antes trabajé en el desarrollo de aplicaciones web.', pd).ok, true);
});

test('guardia: casos de la corrida final de ficha-bench (22:39)', () => {
  const lucia = JSON.parse(fs.readFileSync(new URL('../../personajes/persona-002/identity.json', import.meta.url)));
  const elena = JSON.parse(fs.readFileSync(new URL('../../personajes/persona-003/identity.json', import.meta.url)));
  assert.equal(verificarFrase('Hace dos décadas, como ingeniero de software, construí aplicaciones web y sistemas de datos para empresas medianas.', permitidosDe(daniel, 'Cuéntame tu historia')).ok, false);
  assert.equal(verificarFrase('Antes de dedicarme a esto, trabajé en el desarrollo web para una pequeña empresa local.', permitidosDe(lucia, '¿Qué hacías antes?')).ok, false);
  assert.equal(verificarFrase('Hace cien años enseñando ciencias básicas y participando en proyectos comunitarios.', permitidosDe(elena, '¿Qué hacías antes?')).ok, false);
  assert.equal(verificarFrase('Antes de dedicarme a esta carrera, trabajé en el desarrollo de aplicaciones web y sistemas de datos para empresas medianas.', permitidosDe(daniel, '¿Qué hacías antes?')).ok, true);
  assert.equal(verificarFrase('Te recomiendo practicar un poco cada día.', permitidosDe(daniel, '')).ok, true);
});
