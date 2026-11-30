// Pruebas del movimiento: biblioteca (12 perfiles, 3–5 variantes, validación), mezclador por capas (determinismo,
// límites, M/B/P gana a la sonrisa, parpadeo natural, sin ciclos idénticos) y visemas con coarticulación.
//   node --test micro-persona/tests/unit/mixer.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { BIBLIOTECA, PERFILES, validarVariante, movimientosDePersonaje, validarMovimiento, curva } from '../../animation/motion-library.js';
import { MezcladorMovimiento, LIMITES_POSE } from '../../animation/motion-mixer.js';
import { bocaEn, serializarVisemas, leerVisemas, TABLA_BOCA } from '../../animation/visemas-boca.js';

test('biblioteca: 12 perfiles con 3–5 variantes válidas', () => {
  assert.equal(PERFILES.length, 12);
  for (const p of PERFILES) {
    const vs = BIBLIOTECA[p];
    assert.ok(vs.length >= 3 && vs.length <= 5, `${p}: ${vs.length}`);
    for (const v of vs) assert.deepEqual(validarVariante(v), [], v.id);
  }
  const ids = PERFILES.flatMap((p) => BIBLIOTECA[p].map((v) => v.id));
  assert.equal(new Set(ids).size, ids.length, 'ids únicos');
  for (const m of movimientosDePersonaje(42)) assert.deepEqual(validarMovimiento(m), []);
  const malo = { ...BIBLIOTECA.SMILING[0], expr: { smile: 0.95 } };
  assert.ok(validarVariante(malo).length > 0, 'sonrisa exagerada rechazada');
  assert.ok(validarVariante({ ...BIBLIOTECA.IDLE[0], codigo: 'x' }).length > 0);
});

test('curvas Hermite: pasan por las claves', () => {
  const k = [[0, 0], [0.5, 2], [1, 0]];
  assert.equal(curva(k, 0), 0); assert.equal(curva(k, 0.5), 2); assert.equal(curva(k, 1), 0);
  assert.ok(curva(k, 0.25) > 0 && curva(k, 0.25) < 2);
});

const correr = (m, desde, hasta, paso = 1000 / 30, cada) => { const out = []; for (let t = desde; t <= hasta; t += paso) { cada?.(t, m); out.push(m.paso(t)); } return out; };

test('mezclador: determinista con la misma semilla y distinto con otra', () => {
  const a = correr(new MezcladorMovimiento({ seed: 7 }), 0, 8000);
  const b = correr(new MezcladorMovimiento({ seed: 7 }), 0, 8000);
  const c = correr(new MezcladorMovimiento({ seed: 8 }), 0, 8000);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a.map((p) => p.headYaw), c.map((p) => p.headYaw));
});

test('mezclador: respeta los límites anatómicos en todos los perfiles', () => {
  const m = new MezcladorMovimiento({ seed: 3, intensidad: 1.2 });
  let t = 0;
  for (const p of PERFILES) {
    m.setPerfil(p, t);
    for (const pose of correr(m, t, t + 3000)) {
      for (const [k, [lo, hi]] of Object.entries(LIMITES_POSE)) assert.ok(pose[k] >= lo - 1e-9 && pose[k] <= hi + 1e-9, `${p}.${k}=${pose[k]}`);
      for (const k of ['blinkL', 'blinkR', 'jawOpen', 'lipsClosed', 'mouthRound', 'mouthWide']) assert.ok(pose[k] >= 0 && pose[k] <= 1, `${p}.${k}`);
    }
    t += 3000;
  }
});

test('mezclador: el cierre M/B/P gana a la sonrisa (labios cerrados, mandíbula ≈ 0)', () => {
  const m = new MezcladorMovimiento({ seed: 1 });
  m.setPerfil('SMILING', 0);
  const visemas = [{ v: 'A', start: 0, end: 0.12 }, { v: 'MBP', start: 0.12, end: 0.2 }, { v: 'A', start: 0.2, end: 0.35 }];
  correr(m, 0, 1500);
  m.setHabla({ visemas, t: 0.16 - 0.03 }); // centro del segmento MBP menos la anticipación
  const p = m.paso(1600);
  assert.ok(p.smile > 0.2, `sonrisa activa (${p.smile})`);
  assert.ok(p.lipsClosed >= 0.99, `labios cerrados (${p.lipsClosed})`);
  assert.ok(p.jawOpen < 0.05, `mandíbula (${p.jawOpen})`);
  m.setHabla({ visemas, t: 0.28 - 0.03 });
  const a = m.paso(1633);
  assert.ok(a.jawOpen > 0.3 && a.lipsClosed < 0.2, 'vocal A abierta');
});

test('mezclador: parpadeo con frecuencia natural y sin periodicidad', () => {
  const m = new MezcladorMovimiento({ seed: 11 });
  m.setPerfil('LISTENING', 0);
  const poses = correr(m, 0, 120000);
  const inicios = [];
  for (let i = 1; i < poses.length; i++) if (poses[i].blinkL > 0.9 && poses[i - 1].blinkL <= 0.9) inicios.push(i / 30);
  const porMin = inicios.length / 2;
  assert.ok(porMin >= 8 && porMin <= 35, `${porMin} parpadeos/min`);
  const iv = inicios.slice(1).map((t, i) => t - inicios[i]);
  const media = iv.reduce((a, b) => a + b, 0) / iv.length;
  const cv = Math.sqrt(iv.reduce((a, b) => a + (b - media) ** 2, 0) / iv.length) / media;
  assert.ok(cv > 0.25, `intervalos variables (CV ${cv.toFixed(2)})`);
});

test('mezclador: el micromovimiento no se repite como bucle idéntico', () => {
  const m = new MezcladorMovimiento({ seed: 5 });
  const y = correr(m, 0, 60000).map((p) => p.headYaw);
  // autocorrelación: ninguna ventana de 10 s se repite exactamente en el minuto
  const n = 300; let minDif = Infinity;
  for (let d = 30; d + n < y.length; d += 15) { let s = 0; for (let i = 0; i < n; i++) s += Math.abs(y[i] - y[i + d]); minDif = Math.min(minDif, s / n); }
  assert.ok(minDif > 0.02, `diferencia mínima ${minDif}`);
});

test('mezclador: THINKING desvía la mirada; LISTENING la mantiene en la cámara', () => {
  const m = new MezcladorMovimiento({ seed: 2 });
  m.setPerfil('THINKING', 0);
  const th = correr(m, 0, 6000).slice(60);
  m.setPerfil('LISTENING', 6000);
  const li = correr(m, 6000, 12000).slice(60);
  const dist = (ps) => ps.reduce((a, p) => a + Math.hypot(p.gazeX, p.gazeY), 0) / ps.length;
  assert.ok(dist(th) > 2 * dist(li), `pensar ${dist(th).toFixed(2)} vs escuchar ${dist(li).toFixed(2)}`);
});

test('visemas: coarticulación suave, anticipación y silencio neutro', () => {
  const vs = [{ v: 'O', start: 0, end: 0.1 }, { v: 'S', start: 0.1, end: 0.16 }, { v: 'A', start: 0.16, end: 0.3 }];
  const s = bocaEn(vs, 0.13);
  assert.ok(s.mouthRound > 0.05, 'la S se contagia del redondeo de la O vecina');
  const k = []; for (let t = 0; t < 0.3; t += 0.005) k.push(bocaEn(vs, t).jawOpen);
  const saltoMax = Math.max(...k.slice(1).map((x, i) => Math.abs(x - k[i])));
  assert.ok(saltoMax < 0.12, `sin saltos bruscos (${saltoMax.toFixed(3)} por 5 ms)`);
  assert.deepEqual(bocaEn(vs, 5), { jawOpen: 0, mouthWide: 0, mouthRound: 0, lipsClosed: 0, upperLipUp: 0, lowerLipDown: 0 });
});

test('visemes.bin: ida y vuelta', () => {
  assert.deepEqual(leerVisemas(serializarVisemas()), JSON.parse(JSON.stringify(TABLA_BOCA, (k, v) => (typeof v === 'number' ? Math.fround(v) : v))));
  const b = serializarVisemas(); new DataView(b).setUint8(0, 0);
  assert.throws(() => leerVisemas(b), /no válido/);
});
