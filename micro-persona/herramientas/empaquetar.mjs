// Empaqueta MicroPersona para publicar como sitio estático: la app, el SDK, los módulos, los workers, las
// bibliotecas de vendor/ y los personajes iniciales. Los MODELOS no van dentro: se descargan la primera vez de su
// origen con la revisión fijada (o de un espejo propio en <sitio>/micropersona/modelos/).
//   node micro-persona/herramientas/empaquetar.mjs   → trabajo/micropersona-<fecha>.zip
// El servidor debe enviar COOP: same-origin y COEP: require-corp (hilos de WASM), como herramientas/servir.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { crearZip } from '../identity/zip.js';

const RAIZ = path.resolve(new URL('../..', import.meta.url).pathname);
const APP = path.join(RAIZ, 'micro-persona');
const INCLUIR = ['ui', 'sdk', 'core', 'identity', 'conversation', 'memory', 'speech', 'animation', 'workers', 'persistence', 'safety', 'personajes', 'vendor'];
const EXCLUIR = /(\.test\.mjs$|\.map$|\/\.DS_Store$)/;
const archivos = [];
function recorrer(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) recorrer(p);
    else if (!EXCLUIR.test(p)) archivos.push({ nombre: 'micropersona/' + path.relative(APP, p).split(path.sep).join('/'), datos: new Uint8Array(fs.readFileSync(p)) });
  }
}
for (const d of INCLUIR) { const p = path.join(APP, d); if (fs.existsSync(p)) recorrer(p); else console.error('falta', d, d === 'vendor' ? '(ejecuta preparar-vendor.mjs)' : ''); }
archivos.push({ nombre: 'micropersona/modelos.json', datos: new Uint8Array(fs.readFileSync(path.join(APP, 'modelos.json'))) });
archivos.push({ nombre: 'micropersona/LEEME.txt', datos: new TextEncoder().encode('MicroPersona: abre micropersona/ui/ en un servidor con COOP same-origin y COEP require-corp.\nLos modelos se descargan la primera vez (ver docs/micropersona/licencias.md del repositorio).\nInventario de bibliotecas: vendor/inventario.json\n') });
const zip = crearZip(archivos);
const salida = path.join(RAIZ, 'trabajo', `micropersona-${new Date().toISOString().slice(0, 10)}.zip`);
fs.mkdirSync(path.dirname(salida), { recursive: true });
fs.writeFileSync(salida, zip);
console.log(salida, `${archivos.length} archivos`, `${(zip.length / 1048576).toFixed(1)} MiB`);
