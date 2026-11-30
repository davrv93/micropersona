// Servidor local de MicroPersona, sin dependencias.
//   node micro-persona/herramientas/servir.mjs [puerto=8170]
// Rutas:
//   /micropersona/            → micro-persona/ (la app vive en /micropersona/ui/)
//   /micropersona/modelos/…   → trabajo/modelos/… (espejo local de los modelos; en la web salen de su origen)
//   /microimage/{a,b,c}/…     → modelos/ (MobileStyleGAN y MediaPipe de MicroImage, para crear retratos)
// Cabeceras COOP/COEP: la página queda aislada entre orígenes, así wllama y ONNX Runtime pueden usar hilos.
// Soporta Range (wllama baja los modelos grandes por partes).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const RAIZ = path.resolve(new URL('../..', import.meta.url).pathname);
const APP = path.join(RAIZ, 'micro-persona');
const MODELOS_MP = path.join(RAIZ, 'trabajo', 'modelos');
const MODELOS_MI = path.join(RAIZ, 'modelos');
const puerto = Number(process.argv[2] || process.env.PUERTO || 8170);
const sinAislamiento = process.argv.includes('--sin-aislamiento');

const TIPOS = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm', '.onnx': 'application/octet-stream', '.gguf': 'application/octet-stream',
  '.bin': 'application/octet-stream', '.task': 'application/octet-stream', '.webp': 'image/webp', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.wav': 'audio/wav', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8',
  '.persona': 'application/zip', '.zip': 'application/zip',
};

function resolver(u) {
  if (u.startsWith('/micropersona/modelos/')) return [MODELOS_MP, u.slice('/micropersona/modelos/'.length), true];
  if (u.startsWith('/micropersona/')) return [APP, u.slice('/micropersona/'.length) || 'ui/index.html', false];
  if (/^\/microimage\/[abc]\//.test(u)) return [MODELOS_MI, u.slice('/microimage/'.length), true];
  return null;
}

http.createServer((q, r) => {
  let u;
  try { u = decodeURIComponent(new URL(q.url, 'http://x').pathname); } catch { r.statusCode = 400; return r.end(); }
  if (u === '/' || u === '/micropersona' || u === '/micropersona/') { r.writeHead(302, { location: '/micropersona/ui/' }); return r.end(); }
  if (u === '/micropersona/modelos.json') { // en local, el espejo es trabajo/modelos/ (en producción se publica el archivo)
    const cuerpo = JSON.stringify({ espejo: fs.existsSync(MODELOS_MP), nota: 'servir.mjs: espejo local en trabajo/modelos/' });
    r.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-cache', 'cross-origin-resource-policy': 'same-origin', ...(sinAislamiento ? {} : { 'cross-origin-opener-policy': 'same-origin', 'cross-origin-embedder-policy': 'require-corp' }) });
    return r.end(cuerpo);
  }
  const res = resolver(u);
  if (!res) { r.statusCode = 404; return r.end(); }
  const [base, relCrudo, esModelo] = res;
  let rel = path.normalize(relCrudo);
  if (rel.endsWith('/') || rel === '.') rel = path.join(rel, 'index.html');
  const f = path.join(base, rel);
  if (!f.startsWith(base + path.sep)) { r.statusCode = 403; return r.end(); }
  fs.stat(f, (e, st) => {
    if (!e && st.isDirectory()) { r.writeHead(302, { location: u.replace(/\/?$/, '/') }); return r.end(); }
    if (e || !st.isFile()) { r.statusCode = 404; return r.end(); }
    const h = {
      'content-type': TIPOS[path.extname(f).toLowerCase()] || 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'accept-ranges': 'bytes',
      'cache-control': esModelo ? 'public, max-age=31536000, immutable' : 'no-cache',
      'cross-origin-resource-policy': 'same-origin',
    };
    if (!sinAislamiento) { h['cross-origin-opener-policy'] = 'same-origin'; h['cross-origin-embedder-policy'] = 'require-corp'; }
    const rango = /^bytes=(\d*)-(\d*)$/.exec(q.headers.range || '');
    if (rango && (rango[1] || rango[2])) {
      let ini = rango[1] ? Number(rango[1]) : st.size - Number(rango[2]);
      let fin = rango[1] && rango[2] ? Number(rango[2]) : st.size - 1;
      if (!rango[1]) fin = st.size - 1;
      if (ini < 0 || ini >= st.size || fin < ini) { r.writeHead(416, { 'content-range': `bytes */${st.size}` }); return r.end(); }
      fin = Math.min(fin, st.size - 1);
      r.writeHead(206, { ...h, 'content-range': `bytes ${ini}-${fin}/${st.size}`, 'content-length': fin - ini + 1 });
      if (q.method === 'HEAD') return r.end();
      return fs.createReadStream(f, { start: ini, end: fin }).pipe(r);
    }
    r.writeHead(200, { ...h, 'content-length': st.size });
    if (q.method === 'HEAD') return r.end();
    fs.createReadStream(f).pipe(r);
  });
}).listen(puerto, '127.0.0.1', () => console.log(`MicroPersona en http://127.0.0.1:${puerto}/micropersona/ui/${sinAislamiento ? ' (sin aislamiento)' : ''}`));
