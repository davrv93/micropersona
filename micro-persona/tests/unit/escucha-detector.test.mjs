// Pruebas unitarias de la escucha (sin navegador): máquina de estados del VAD, filtro de eco, WER.
//   node --test micro-persona/tests/unit/escucha-detector.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { DetectorVoz } from '../../speech/vad/detector.js';
import { esEco, esAlucinacion, wer, numeroAPalabras, recortarBucles } from '../../speech/stt/texto.js';

const T = 512;
/** Alimenta una secuencia de probabilidades (una por trama de 32 ms) y junta los eventos. */
function correr(det, probs, desde = 0) {
  const ev = [];
  probs.forEach((p, i) => { for (const e of det.procesar(p, new Float32Array(T).fill(p), (desde + i) * T)) ev.push({ ...e, trama: desde + i }); });
  return ev;
}
const rep = (p, n) => Array(n).fill(p);

test('inicio inmediato y fin tras la redención', () => {
  const d = new DetectorVoz({ redencionMs: 704 });            // 22 tramas
  const ev = correr(d, [...rep(0.05, 20), ...rep(0.9, 30), ...rep(0.05, 30)]);
  assert.equal(ev[0].tipo, 'voz-inicio');
  assert.equal(ev[0].trama, 20, 'voz-inicio en la primera trama con voz');
  const fin = ev.find((e) => e.tipo === 'voz-fin');
  assert.ok(fin, 'hay voz-fin');
  assert.equal(fin.trama, 50 + 21, 'voz-fin al completar 22 tramas de silencio');
  // audio = prePad (10 tramas) + 30 de voz + postPad (5)
  assert.equal(fin.audio.length, (10 + 30 + 5) * T);
});

test('una pausa corta no corta el turno (redención) y la histéresis mantiene la voz', () => {
  const d = new DetectorVoz({ redencionMs: 700 });
  const ev = correr(d, [...rep(0.9, 20), ...rep(0.05, 15), ...rep(0.4, 5), ...rep(0.9, 20), ...rep(0.05, 30)]);
  assert.equal(ev.filter((e) => e.tipo === 'voz-inicio').length, 1);
  assert.equal(ev.filter((e) => e.tipo === 'voz-fin').length, 1);
});

test('voz demasiado corta se descarta', () => {
  const d = new DetectorVoz({ minVozMs: 250 });
  const ev = correr(d, [...rep(0.05, 5), ...rep(0.9, 4), ...rep(0.05, 40)]);
  assert.deepEqual(ev.map((e) => e.tipo), ['voz-inicio', 'descartado']);
  assert.equal(ev[1].motivo, 'muy-corto');
});

test('con el personaje hablando hace falta confirmar 300 ms por encima del umbral alto', () => {
  const d = new DetectorVoz({ confirmarAvatarMs: 300, umbralInicioAvatar: 0.8 });
  d.setAvatar(true, 0);
  // eco moderado (0.6): nunca confirma
  let ev = correr(d, rep(0.6, 40));
  assert.equal(ev.length, 0);
  // golpe de 3 tramas a 0.95: no confirma
  ev = correr(d, [...rep(0.95, 3), ...rep(0.1, 10)], 40);
  assert.equal(ev.length, 0);
  // voz real: 10 tramas (320 ms) a 0.95 → confirma en la décima
  ev = correr(d, [...rep(0.95, 12), ...rep(0.05, 30)], 53);
  assert.equal(ev[0].tipo, 'voz-inicio');
  assert.equal(ev[0].duranteAvatar, true);
  assert.equal(ev[0].trama, 53 + 9);
  assert.equal(ev.find((e) => e.tipo === 'voz-fin').duranteAvatar, true);
});

test('semidúplex ignora el micrófono mientras habla el personaje y su cola de eco', () => {
  const d = new DetectorVoz({ colaEcoMs: 600 });
  d.setSemiduplex(true);
  d.setAvatar(true, 0);
  assert.equal(correr(d, rep(0.99, 40)).length, 0);
  d.setAvatar(false, 40 * T);
  assert.equal(correr(d, rep(0.99, 15), 40).length, 0, 'durante la cola de 600 ms sigue ignorando');
  const ev = correr(d, rep(0.99, 5), 55);
  assert.equal(ev[0].tipo, 'voz-inicio');
});

test('pulsar para hablar', () => {
  const d = new DetectorVoz();
  d.setModo('pulsar');
  assert.equal(correr(d, rep(0.9, 20)).length, 0, 'sin pulsar no abre turno');
  assert.equal(d.pulsar(true, 20 * T)[0].tipo, 'voz-inicio');
  correr(d, [...rep(0.9, 20), ...rep(0.05, 40)], 20);       // el silencio NO cierra el turno
  const fin = d.pulsar(false, 80 * T);
  assert.equal(fin[0].tipo, 'voz-fin');
  assert.equal(fin[0].motivo, 'pulsar');
  assert.equal(fin[0].audio.length, (4 + 20 + 13) * T, 'pausa de 40 tramas acortada a 400 ms (13 tramas)');
  d.pulsar(true, 80 * T); correr(d, rep(0.05, 10), 80);
  assert.equal(d.pulsar(false, 90 * T)[0].motivo, 'sin-voz');
});

test('filtro de eco por bigramas (patrón Rosa)', () => {
  const dicho = ['Claro, con gusto te cuento sobre mi experiencia en proyectos de software.'];
  assert.equal(esEco('con gusto te cuento sobre mi experiencia', dicho), true);
  assert.equal(esEco('Perdona, ¿puedes explicar eso con un ejemplo concreto?', dicho), false);
  assert.equal(esEco('¿qué proyectos de software te gustan más?', dicho), false, 'comparte un par, no la mayoría');
  assert.equal(esEco('Cuéntame más sobre tu experiencia', dicho), false);
  const dichoC = ['Es una buena pregunta, déjame pensarlo un momento antes de responder.'];
  assert.equal(esEco('Dejen que pensar lo momento antes de responder.', dichoC), true, 'eco mal transcrito (trigramas)');
  assert.equal(esEco('Es una movienda, pero de un deja de pensarlo un momento antes de responder.', dichoC), true, 'eco mal transcrito (mixto)');
  assert.equal(esEco('Es una pregunta difícil', dichoC), false, 'reusa palabras, no es eco');
});

test('alucinaciones típicas de Whisper', () => {
  assert.equal(esAlucinacion('Subtítulos realizados por la comunidad de Amara.org'), true);
  assert.equal(esAlucinacion('...'), true);
  assert.equal(esAlucinacion('Gracias por tu tiempo, fue una conversación muy útil.'), false);
});

test('WER con cifras normalizadas', () => {
  assert.equal(numeroAPalabras(35), 'treinta y cinco');
  assert.equal(numeroAPalabras(1500), 'mil quinientos');
  assert.equal(wer('Tengo treinta y cinco años', 'Tengo 35 años.').wer, 0);
  assert.equal(wer('Mi presupuesto es de mil quinientos soles', 'Mi presupuesto es de 1.500 soles').wer, 0);
  assert.equal(wer('hola a todos', 'hola todos').errores, 1);
});

test('bucles de repetición de Whisper', () => {
  assert.equal(recortarBucles('Creo que la apertura de la estructura de la estructura de la estructura de la estructura'), 'Creo que la apertura de la estructura');
  assert.equal(recortarBucles('no no no quiero eso'), 'no no no quiero eso', 'frases cortas no se tocan');
  assert.equal(recortarBucles('Mi presupuesto es de 1.500 soles para el proyecto.'), 'Mi presupuesto es de 1.500 soles para el proyecto.');
});
