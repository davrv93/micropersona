// Copia a micro-persona/vendor/ las bibliotecas de terceros que la página carga (no van a git).
//   node micro-persona/herramientas/preparar-vendor.mjs
// Cada entrada: [origen relativo a la raíz del worktree, destino relativo a vendor/].
// Para añadir una biblioteca, añade aquí (o en herramientas/vendor-<área>.json) sus archivos y su licencia en docs/micropersona/licencias.md.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const RAIZ = path.resolve(new URL('../..', import.meta.url).pathname);
const VENDOR = path.join(RAIZ, 'micro-persona', 'vendor');

export const ARCHIVOS = [
  // wllama 4.0.0 (MIT) — llama.cpp en WASM, LLM local en el navegador
  ['node_modules/@wllama/wllama/esm/index.js', 'wllama/index.js'],
  ['node_modules/@wllama/wllama/esm/wasm/wllama.wasm', 'wllama/wllama.wasm'],
  ['node_modules/@wllama/wllama/LICENCE', 'wllama/LICENCE'],
  // onnxruntime-web 1.31.1 (MIT) — Piper, Silero VAD
  ['node_modules/onnxruntime-web/dist/ort.wasm.min.mjs', 'ort/ort.wasm.min.mjs'],
  ['node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs', 'ort/ort-wasm-simd-threaded.mjs'],
  ['node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm', 'ort/ort-wasm-simd-threaded.wasm'],
  ['node_modules/onnxruntime-web/README.md', 'ort/README-licencia-MIT.md'],
];

// Listas extra por área: herramientas/vendor-<área>.json con el mismo formato [[origen, destino], …]
const HERR = path.join(RAIZ, 'micro-persona', 'herramientas');
const extras = fs.readdirSync(HERR).filter((f) => /^vendor-.+\.json$/.test(f)).flatMap((f) => JSON.parse(fs.readFileSync(path.join(HERR, f), 'utf8')));
const lista = [...ARCHIVOS, ...extras];

const informe = [];
for (const [o, d] of lista) {
  const src = path.join(RAIZ, o), dst = path.join(VENDOR, d);
  if (!fs.existsSync(src)) { console.error('FALTA', o, '(¿npm install?)'); process.exitCode = 1; continue; }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  const buf = fs.readFileSync(dst);
  informe.push({ archivo: d, bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex') });
}
fs.writeFileSync(path.join(VENDOR, 'inventario.json'), JSON.stringify(informe, null, 2));
console.log(`vendor/: ${informe.length} archivos, ${(informe.reduce((a, b) => a + b.bytes, 0) / 1048576).toFixed(1)} MiB`);
