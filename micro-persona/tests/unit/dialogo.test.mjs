// Quién es quién: memoria de la persona usuaria, rutas de identidad y guardia de repetición.
//   node --test micro-persona/tests/unit/dialogo.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { MemoriaUsuario, enrutarDialogo, esRepeticion } from '../../conversation/dialogo.js';
import { responderDesdeFicha } from '../../conversation/ficha.js';

const daniel = JSON.parse(fs.readFileSync(new URL('../../personajes/persona-001/identity.json', import.meta.url)));
const ruta = (t, u = new MemoriaUsuario()) => { const nuevo = u.actualizar(t); return enrutarDialogo(t, { identidad: daniel, usuario: u, nuevo }); };

test('la conversación del usuario (28-11 17:45) ya no confunde quién es quién', () => {
  const u = new MemoriaUsuario();
  assert.equal(ruta('Hola, me llamo Ana.', u).frase, 'Mucho gusto, Ana.');
  assert.equal(u.nombre, 'Ana');
  assert.equal(ruta('¿Cómo me llamo?', u).frase, 'Te llamas Ana.');
  assert.equal(ruta('¿cómo te llamas?', u).frase, 'Me llamo Daniel Herrera.');
  assert.equal(ruta('dijiste que te llamabas daniel', u).frase, 'Sí, me llamo Daniel Herrera.');
  assert.equal(ruta('Dijiste que te llamabas Pedro.', u).frase, 'No, me llamo Daniel Herrera.');
  assert.match(ruta('¿Eres una persona real?', u).frase, /sintético/);
  assert.equal(ruta('¿Cómo me llamo?').frase, 'Todavía no me has dicho tu nombre. ¿Cómo te llamas?');
  assert.equal(ruta('me llamo ana lucía').frase, 'Mucho gusto, Ana Lucía.', 'transcripción en minúsculas');
  assert.equal(ruta('Soy ingeniero de sistemas.'), null, '«soy + profesión» no es un nombre');
  assert.equal(ruta('¿Qué opinas de Python?'), null);
  assert.equal(ruta('Me llamo Ana, ¿qué me recomiendas?').sigue, true, 'el resto del mensaje sigue al modelo');
});

test('habilidades y experiencia salen de la ficha', () => {
  assert.match(responderDesdeFicha(daniel, 'cuales son tus habilidades').frase, /^Sé diseñar aplicaciones web/);
  assert.match(responderDesdeFicha(daniel, '¿Qué experiencia tienes?').frase, /doce años/);
});

test('memoria de la persona separada de la identidad', () => {
  const u = new MemoriaUsuario();
  u.actualizar('Me llamo Ana y trabajo como diseñadora gráfica.');
  assert.equal(u.paraPrompt(), 'Hablas con Ana, que trabaja como diseñadora gráfica. Esos datos son de Ana, no tuyos: háblale de tú.');
});

test('guardia de repetición: eco del usuario y frases ya dichas', () => {
  assert.equal(esRepeticion('Dijiste que te llamaba Daniel.', { ultimoMensaje: 'dijiste que te llamabas daniel' }), 'eco');
  assert.equal(esRepeticion('Me gusta enseñar.', { previas: ['Me gusta enseñar.'] }), 'repetida');
  assert.equal(esRepeticion('Python es un buen primer lenguaje.', { previas: ['Hola.'], ultimoMensaje: '¿Qué opinas de Python?' }), false);
});

test('no se apropia de los datos de la persona («Ana, soy una diseñadora gráfica», medido)', async () => {
  const { seApropia } = await import('../../conversation/dialogo.js');
  const u = new MemoriaUsuario(); u.actualizar('Me llamo Ana. Trabajo como diseñadora gráfica.');
  assert.ok(seApropia('Ana, soy una diseñadora gráfica y aprendí Python primero.', u));
  assert.ok(seApropia('Me llamo Ana.', u));
  assert.ok(!seApropia('Como diseñadora gráfica, te conviene aprender Python.', u));
  assert.ok(!seApropia('Soy ingeniero de software.', u));
});

test('apropiación medida en el guion: «soy una persona sintética que trabaja como diseñadora gráfica»', async () => {
  const { seApropia, esRepeticion } = await import('../../conversation/dialogo.js');
  const u = new MemoriaUsuario(); u.actualizar('Me llamo Ana. Trabajo como diseñadora gráfica.');
  assert.ok(seApropia('Ana, soy una persona sintética que trabaja como diseñadora gráfica.', u));
  assert.ok(!seApropia('Dado que trabajas como diseñadora gráfica, te conviene aprender Python.', u));
  assert.equal(esRepeticion('Dado que trabajas como diseñadora gráfica,', { ultimoMensaje: 'Trabajo como diseñadora gráfica. ¿Qué me recomiendas aprender?' }), false);
});
