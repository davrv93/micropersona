// Pruebas unitarias del proveedor local (sin navegador): configuración recomendada y validación de opciones.
//   node --test micro-persona/tests/unit/llm-local.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { LocalLlmProvider, recommendedConfig, MODELOS, MODELO_POR_DEFECTO } from '../../conversation/providers/local-llm.js';

test('recommendedConfig: nunca más de 4 hilos ni más de la mitad de los núcleos', () => {
  assert.equal(recommendedConfig({ hardwareConcurrency: 16, deviceMemory: 8 }).nThreads, 4);
  assert.equal(recommendedConfig({ hardwareConcurrency: 6, deviceMemory: 8 }).nThreads, 3);
  assert.equal(recommendedConfig({ hardwareConcurrency: 2, deviceMemory: 8 }).nThreads, 1);
});

test('recommendedConfig: PC débil (4 GB o ≤ 4 núcleos) usa como mucho 2 hilos', () => {
  const c = recommendedConfig({ hardwareConcurrency: 8, deviceMemory: 4 });
  assert.equal(c.weakPc, true);
  assert.ok(c.nThreads <= 2);
  assert.equal(recommendedConfig({ hardwareConcurrency: 4, deviceMemory: 8 }).weakPc, true);
});

test('recommendedConfig: contexto 2048 salvo con 2 GB o menos', () => {
  assert.equal(recommendedConfig({ hardwareConcurrency: 4, deviceMemory: 4 }).nCtx, 2048);
  assert.equal(recommendedConfig({ hardwareConcurrency: 4, deviceMemory: 2 }).nCtx, 1024);
});

test('recommendedConfig: especulación apagada (no cumple la regla del benchmark) y lote pequeño', () => {
  const c = recommendedConfig({ hardwareConcurrency: 8, deviceMemory: 8 });
  assert.equal(c.speculative, 'off');
  assert.equal(c.nBatch, 64);
  assert.equal(recommendedConfig({ hardwareConcurrency: 4, deviceMemory: 4 }).nBatch, 32);
});

test('constructor: valida el modo de especulación', () => {
  assert.throws(() => new LocalLlmProvider({ speculative: 'magia' }));
  assert.throws(() => new LocalLlmProvider({ speculative: 'draft' }), /draftUrl/);
  const p = new LocalLlmProvider({ modelUrl: 'https://example.org/m.gguf', nThreads: 2, nCtx: 1024 });
  assert.equal(p.id, 'local');
  assert.equal(p.label, 'IA local en tu equipo');
  assert.equal(p.loaded, false);
  assert.equal(p.nCtx, 1024);
});

test('stream sin modelo cargado falla con un mensaje claro', async () => {
  const p = new LocalLlmProvider({ modelUrl: 'https://example.org/m.gguf' });
  await assert.rejects(async () => { for await (const _ of p.stream({ messages: [] })) { /* nada */ } }, /no está cargado/);
});

test('catálogo: URLs de producción fijadas a una revisión', () => {
  for (const m of Object.values(MODELOS)) {
    assert.match(m.url, new RegExp(`/resolve/${m.revision}/`));
    assert.match(m.revision, /^[0-9a-f]{40}$/);
    assert.match(m.sha256, /^[0-9a-f]{64}$/);
  }
  assert.ok(MODELO_POR_DEFECTO.bytes <= 400 * 1024 * 1024);
});
