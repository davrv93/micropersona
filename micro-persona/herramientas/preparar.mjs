// Descarga las bibliotecas que no van en git (la primera vez) y verifica su SHA-256.
//   node micro-persona/herramientas/preparar.mjs
// Transformers.js 4.3.2 no se versiona aquí: el escáner de secretos de GitHub confunde nombres de modelos del archivo
// minificado (p. ej. «MistralForCausalLM») con una clave. Es el archivo publicado en npm, sin cambios.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const RAIZ = path.resolve(new URL('..', import.meta.url).pathname);
const ARCHIVOS = [{
  destino: 'vendor/transformers/transformers.web.min.js',
  url: 'https://unpkg.com/@huggingface/transformers@4.3.2/dist/transformers.web.min.js',
  sha256: 'ecaf2c7dce4bcbe882d1ec6e67c2f537720e0e47169e5f7e60f2c019fba91682',
}];
const huella = (b) => crypto.createHash('sha256').update(b).digest('hex');

for (const a of ARCHIVOS) {
  const f = path.join(RAIZ, a.destino);
  if (fs.existsSync(f) && huella(fs.readFileSync(f)) === a.sha256) continue;
  process.stdout.write(`Descargando ${a.destino}… `);
  const r = await fetch(a.url);
  if (!r.ok) throw new Error(`HTTP ${r.status} en ${a.url}`);
  const b = Buffer.from(await r.arrayBuffer());
  if (huella(b) !== a.sha256) throw new Error(`SHA-256 distinto en ${a.destino}: no se guarda`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, b);
  console.log(`listo (${(b.length / 1024).toFixed(0)} KB, SHA-256 verificado)`);
}
