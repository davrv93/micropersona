// Pruebas de geometría, malla y retargeting del retrato (Node, sin navegador).
//   node --test micro-persona/tests/unit/render-malla.test.mjs
// Requiere micro-persona/vendor/delaunator (node micro-persona/herramientas/preparar-vendor.mjs) y los
// personajes iniciales (micro-persona/personajes/persona-00X/geometry.bin).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { leerGeometria, serializarGeometria, medirRetrato } from '../../animation/geometria.js';
import { construirMalla, TIPO } from '../../animation/render-malla.js';
import { crearRetargeting, aplicarPose } from '../../animation/retargeting-retrato.js';
import { LABIOS } from '../../animation/geometria-indices.js';

const RAIZ = path.resolve(new URL('../..', import.meta.url).pathname);
const ids = fs.existsSync(path.join(RAIZ, 'personajes')) ? fs.readdirSync(path.join(RAIZ, 'personajes')).filter((d) => fs.existsSync(path.join(RAIZ, 'personajes', d, 'geometry.bin'))) : [];
const leer = (id) => leerGeometria(fs.readFileSync(path.join(RAIZ, 'personajes', id, 'geometry.bin')));

function plegados(m, d) {
  let n = 0;
  for (let t = 0; t < m.T; t++) {
    if (m.tipo[t] !== TIPO.PIEL) continue;
    const a = m.indices[t * 3], b = m.indices[t * 3 + 1], c = m.indices[t * 3 + 2];
    if ((d[b * 2] - d[a * 2]) * (d[c * 2 + 1] - d[a * 2 + 1]) - (d[b * 2 + 1] - d[a * 2 + 1]) * (d[c * 2] - d[a * 2]) < -0.5) n++;
  }
  return n;
}
const dist = (m, d, i, j) => { const a = m.verticeDe[i], b = m.verticeDe[j]; return Math.hypot(d[a * 2] - d[b * 2], d[a * 2 + 1] - d[b * 2 + 1]); };

test('hay personajes con geometry.bin', () => { assert.ok(ids.length >= 3, 'faltan personajes: ' + ids.join(',')); });

for (const id of ids) {
  test(`${id}: geometry.bin ida y vuelta`, () => {
    const g = leer(id);
    assert.equal(g.landmarks.length, 478 * 3);
    const g2 = leerGeometria(serializarGeometria(g));
    assert.deepEqual(Array.from(g2.landmarks), Array.from(g.landmarks));
    assert.deepEqual(g2.blendshapes, g.blendshapes);
    const md = medirRetrato(g);
    assert.ok(Math.abs(md.yaw) < 8 && md.aberturaLabios < 0.03, `retrato no frontal o boca abierta: yaw ${md.yaw} labios ${md.aberturaLabios}`);
  });

  test(`${id}: malla sin restricciones fallidas ni triángulos invertidos en reposo`, () => {
    const m = construirMalla(leer(id), 512);
    assert.equal(m.info.fallidas, 0, 'contornos no recuperados');
    assert.equal(m.info.invertidosReposo, 0, 'triángulos de piel invertidos en reposo');
    assert.ok(m.info.boca >= 16 && m.info.ojo >= 12, JSON.stringify(m.info));
  });

  test(`${id}: pose neutra = reposo; lipsClosed cierra con sonrisa; parpadeo cierra; mandíbula abre`, () => {
    const m = construirMalla(leer(id), 512), R = crearRetargeting(m);
    let d = Float32Array.from(aplicarPose(R, {}));
    let maxDelta = 0;
    for (let k = 0; k < m.N; k++) if (m.lm[k] < 468) maxDelta = Math.max(maxDelta, Math.hypot(d[k * 2] - m.x0[k], d[k * 2 + 1] - m.y0[k]));
    assert.ok(maxDelta < 0.01, 'la pose neutra mueve vértices: ' + maxDelta);

    d = Float32Array.from(aplicarPose(R, { smile: 0.5, jawOpen: 0.3, lipsClosed: 1 }));
    for (let c = 1; c < 10; c++) assert.ok(dist(m, d, LABIOS.intSup[c], LABIOS.intInf[c]) < 0.6, `labios internos no se tocan en la columna ${c}`);

    // parpadeo completo: la abertura del ojo (triángulos OJO) queda sin área visible
    const areaTipo = (dd, tp) => { let s = 0; for (let t = 0; t < m.T; t++) { if (m.tipo[t] !== tp) continue; const a = m.indices[t * 3], b = m.indices[t * 3 + 1], c = m.indices[t * 3 + 2]; s += Math.abs((dd[b * 2] - dd[a * 2]) * (dd[c * 2 + 1] - dd[a * 2 + 1]) - (dd[b * 2 + 1] - dd[a * 2 + 1]) * (dd[c * 2] - dd[a * 2])) / 2; } return s; };
    const ojoAbierto = areaTipo(aplicarPose(R, {}), TIPO.OJO);
    d = Float32Array.from(aplicarPose(R, { blinkL: 1, blinkR: 1 }));
    const ojoCerrado = areaTipo(d, TIPO.OJO);
    assert.ok(ojoCerrado < 0.025 * ojoAbierto && ojoCerrado < 25, // rendijas subpíxel (<0,3 px) entre las dos polilíneas del cierre
      `párpados no cerrados: ${ojoCerrado.toFixed(1)} px² de ${ojoAbierto.toFixed(1)}`);

    d = Float32Array.from(aplicarPose(R, { jawOpen: 1 }));
    assert.ok(dist(m, d, 13, 14) > 0.3 * m.marco.anchoBoca, 'la mandíbula no abre la boca');
  });

  // Expresiones: cero pliegues. Rotaciones de cabeza: se toleran ≤6 triángulos plegados (combinación extrema: yaw 8 + pitch −6 + mandíbula 1) en la silueta (la mejilla
  // tapa el borde de la cara); el rasterizador pinta de lejos a cerca, así que se ven como oclusión.
  test(`${id}: sin pliegues de piel en las poses de la hoja de contacto`, () => {
    const m = construirMalla(leer(id), 512), R = crearRetargeting(m);
    const poses = [
      { blinkL: 1, blinkR: 1 }, { gazeX: -1 }, { gazeX: 1 }, { gazeY: 1 }, { smile: 1 }, { jawOpen: 1 }, { mouthWide: 1, jawOpen: 0.25 },
      { mouthRound: 1, jawOpen: 0.35 }, { lipsClosed: 1, smile: 0.5 }, { headYaw: 6 }, { headYaw: -6 }, { headPitch: 4 }, { headPitch: -4 },
      { headRoll: 6 }, { browInnerUp: 1 }, { browDown: 1 }, { eyeWide: 1 }, { upperLipUp: 1, lowerLipDown: 1, jawOpen: 0.2 },
      { headYaw: 8, headPitch: -6, smile: 1, jawOpen: 1, blinkL: 1, gazeX: 1 },
    ];
    for (const p of poses) {
      const rot = Object.keys(p).some((k) => k.startsWith('head'));
      const n = plegados(m, aplicarPose(R, p));
      assert.ok(rot ? n <= 6 : n === 0, `${n} pliegues con ${JSON.stringify(p)}`);
    }
  });
}
