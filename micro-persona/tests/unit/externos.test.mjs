// Proveedores externos y resolver con respaldo local, contra un servidor simulado en 127.0.0.1 (sin red real).
//   node --test micro-persona/tests/unit/externos.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { ProveedorExterno } from '../../conversation/providers/externos.js';
import { ResolverProveedor } from '../../conversation/proveedores.js';

const CLAVE = 'sk-prueba-no-real-1234567890';
let vistos = [];
const srv = http.createServer((q, r) => {
  let cuerpo = ''; q.on('data', (c) => (cuerpo += c)); q.on('end', () => {
    vistos.push({ url: q.url, auth: q.headers.authorization, cuerpo });
    if (q.url.startsWith('/falla')) { r.writeHead(429); return r.end('{}'); }
    if (q.url.startsWith('/lento')) return; // nunca responde
    if (q.url === '/v1/chat/completions') {
      const j = JSON.parse(cuerpo);
      if (q.headers.authorization !== `Bearer ${CLAVE}`) { r.writeHead(401); return r.end('{}'); }
      if (!j.stream) { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ choices: [{ message: { content: 'H' } }] })); }
      r.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const t of ['Hola', ', soy', ' Daniel.']) r.write(`data: ${JSON.stringify({ choices: [{ delta: { content: t } }] })}\n\n`);
      r.write('data: [DONE]\n\n'); return r.end();
    }
    if (q.url === '/api/tags') { r.writeHead(200); return r.end(JSON.stringify({ models: [{ name: 'qwen3-1.7b-local:latest' }] })); }
    if (q.url === '/api/chat') {
      r.writeHead(200, { 'content-type': 'application/x-ndjson' });
      r.write(JSON.stringify({ message: { content: 'Claro' } }) + '\n');
      r.write(JSON.stringify({ message: { content: ' que sí.' } }) + '\n');
      r.write(JSON.stringify({ done: true, eval_count: 3 }) + '\n'); return r.end();
    }
    r.writeHead(404); r.end();
  });
});
await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
const base = `http://127.0.0.1:${srv.address().port}`;
test.after(() => srv.close());

const texto = async (p, args = {}) => { let s = '', fin = null; for await (const ev of p.stream({ messages: [{ role: 'user', content: 'hola' }], ...args })) { if (ev.type === 'token') s += ev.text; if (ev.type === 'done') fin = ev; } return { s, fin }; };

test('OpenAI compatible: streaming SSE, clave solo en la cabecera, nunca en JSON', async () => {
  const p = new ProveedorExterno({ preset: 'deepseek', baseUrl: `${base}/v1`, modelo: 'm', clave: CLAVE });
  assert.equal((await p.test()).ok, true);
  const { s, fin } = await texto(p);
  assert.equal(s, 'Hola, soy Daniel.');
  assert.ok(fin.stats.ttftMs >= 0);
  assert.ok(!JSON.stringify(p).includes(CLAVE), 'la clave no sale al serializar');
  assert.ok(!String(p).includes(CLAVE));
  assert.ok(vistos.every((v) => !v.cuerpo.includes(CLAVE)), 'la clave no va en el cuerpo');
});

test('OpenAI compatible: errores clasificados sin filtrar la clave', async () => {
  const mal = new ProveedorExterno({ preset: 'openai', baseUrl: `${base}/v1`, modelo: 'm', clave: 'otra' });
  const r = await mal.test(); assert.equal(r.ok, false); assert.equal(r.tipo, 'auth'); assert.ok(!r.detail.includes('otra'));
  const cuota = new ProveedorExterno({ preset: 'openai', baseUrl: `${base}/falla`, modelo: 'm' });
  await assert.rejects(texto(cuota), (e) => e.tipo === 'cuota');
  const lento = new ProveedorExterno({ preset: 'openai', baseUrl: `${base}/lento`, modelo: 'm', timeoutMs: 300 });
  await assert.rejects(texto(lento), (e) => e.tipo === 'tiempo');
  const red = new ProveedorExterno({ preset: 'openai', baseUrl: 'http://127.0.0.1:9', modelo: 'm' });
  await assert.rejects(texto(red), (e) => e.tipo === 'red');
});

test('Ollama: prueba sin cargar el modelo (lista) y streaming NDJSON con think:false', async () => {
  const p = new ProveedorExterno({ preset: 'ollama', baseUrl: base, modelo: 'qwen3-1.7b-local' });
  assert.equal((await p.test()).ok, true);
  assert.ok(!vistos.some((v) => v.url === '/api/chat'), 'la prueba no genera');
  const { s, fin } = await texto(p);
  assert.equal(s, 'Claro que sí.'); assert.equal(fin.stats.tokens, 3);
  assert.equal(JSON.parse(vistos.at(-1).cuerpo).think, false);
});

test('resolver: sin IA externa usa la local; con externa caída cambia a la local con aviso', async () => {
  const local = { id: 'local', label: 'IA local en tu equipo', loaded: true, async *stream() { yield { type: 'token', text: 'local' }; yield { type: 'done', stats: {} }; } };
  const r = new ResolverProveedor({ crearLocal: () => local });
  r.leerConfig = async function () { this.config = { activa: false }; return this.config; };
  assert.equal((await r.resolver()).etiqueta, 'IA local en tu equipo');
  // externa configurada pero inalcanzable: la prueba falla y se queda la local
  r.leerConfig = async function () { this.config = { activa: true, preset: 'openai', api: 'openai', baseUrl: 'http://127.0.0.1:9', modelo: 'm' }; return this.config; };
  const res = await r.resolver();
  assert.equal(res.proveedor, local); assert.match(res.motivo, /IA local/);
  // externa activa que falla a mitad de sesión (antes del primer token): el turno sigue con la local
  r.activo = new ProveedorExterno({ preset: 'openai', baseUrl: `${base}/falla`, modelo: 'm' });
  const avisos = []; r.addEventListener('aviso', (e) => avisos.push(e.detail));
  let s = ''; for await (const ev of r.stream({ messages: [] })) if (ev.type === 'token') s += ev.text;
  assert.equal(s, 'local'); assert.equal(r.activo, local); assert.equal(avisos.length, 1);
  assert.match(r.etiqueta, /local/);
});
