// IndexedDB mínimo para MicroPersona. Una base, varios almacenes clave→valor.
//   personas  : paquetes de personaje importados o creados (identidad + archivos)
//   sesiones  : historial y resumen de cada entrevista
//   ajustes   : preferencias y la IA externa del usuario (su clave solo vive aquí, en su equipo)
// Si IndexedDB no está disponible (modo privado estricto, pruebas en Node) se usa un almacén en memoria.
const NOMBRE = 'micropersona';
const VERSION = 1;
export const ALMACENES = ['personas', 'sesiones', 'ajustes'];

let _db = null;
const memoria = new Map(ALMACENES.map((a) => [a, new Map()]));

function abrirDb() {
  if (_db) return _db;
  _db = new Promise((res) => {
    if (!globalThis.indexedDB) return res(null);
    let req;
    try { req = indexedDB.open(NOMBRE, VERSION); } catch { return res(null); }
    req.onupgradeneeded = () => { for (const a of ALMACENES) if (!req.result.objectStoreNames.contains(a)) req.result.createObjectStore(a); };
    req.onsuccess = () => res(req.result);
    req.onerror = () => res(null);
    req.onblocked = () => res(null);
  });
  return _db;
}

function tx(db, almacen, modo, fn) {
  return new Promise((res, rej) => {
    const t = db.transaction(almacen, modo);
    const st = t.objectStore(almacen);
    let r;
    try { r = fn(st); } catch (e) { return rej(e); }
    t.oncomplete = () => res(r?.result);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error || new Error('Transacción cancelada'));
  });
}

export async function leer(almacen, clave) {
  const db = await abrirDb();
  if (!db) return memoria.get(almacen).get(clave);
  return tx(db, almacen, 'readonly', (s) => s.get(clave));
}

export async function guardar(almacen, clave, valor) {
  const db = await abrirDb();
  if (!db) { memoria.get(almacen).set(clave, valor); return; }
  await tx(db, almacen, 'readwrite', (s) => s.put(valor, clave));
}

export async function borrar(almacen, clave) {
  const db = await abrirDb();
  if (!db) { memoria.get(almacen).delete(clave); return; }
  await tx(db, almacen, 'readwrite', (s) => s.delete(clave));
}

export async function claves(almacen) {
  const db = await abrirDb();
  if (!db) return [...memoria.get(almacen).keys()];
  return tx(db, almacen, 'readonly', (s) => s.getAllKeys());
}

export async function vaciar(almacen) {
  const db = await abrirDb();
  if (!db) { memoria.get(almacen).clear(); return; }
  await tx(db, almacen, 'readwrite', (s) => s.clear());
}

/** ¿Persiste de verdad? (false = almacén en memoria: se pierde al cerrar). */
export async function persistente() { return !!(await abrirDb()); }
