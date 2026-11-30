// Descarga de modelos con progreso en bytes reales y caché persistente (Cache API).
// Sirve en el hilo principal y en workers. La primera vez baja de la URL (local o remota fijada a una revisión);
// después sale de la caché sin red (fromCache: true).

export const CACHE_MODELOS = 'micropersona-modelos-v1';

/**
 * @typedef {{fase:string, loaded:number, total:number, fromCache:boolean}} Progreso
 */

/**
 * @param {string} url
 * @param {{fase?:string, onProgress?:(p:Progreso)=>void, signal?:AbortSignal, cache?:string|null, tipo?:string}} [o]
 * @returns {Promise<ArrayBuffer>}
 */
export async function descargar(url, { fase = '', onProgress, signal, cache = CACHE_MODELOS, tipo = 'application/octet-stream' } = {}) {
  let c = null;
  if (cache && typeof caches !== 'undefined') { try { c = await caches.open(cache); } catch { c = null; } }
  if (c) {
    const r = await c.match(url).catch(() => null);
    if (r) {
      const buf = await r.arrayBuffer();
      onProgress?.({ fase, loaded: buf.byteLength, total: buf.byteLength, fromCache: true });
      return buf;
    }
  }
  const resp = await fetch(url, { signal, mode: 'cors', credentials: 'omit' });
  if (!resp.ok) throw new Error(`No se pudo descargar ${url} (HTTP ${resp.status})`);
  const total = Number(resp.headers.get('content-length')) || 0;
  const lector = resp.body.getReader();
  const partes = [];
  let loaded = 0, ultimo = 0;
  onProgress?.({ fase, loaded: 0, total, fromCache: false });
  for (;;) {
    const { done, value } = await lector.read();
    if (done) break;
    partes.push(value); loaded += value.byteLength;
    const ahora = Date.now();
    if (ahora - ultimo > 100) { ultimo = ahora; onProgress?.({ fase, loaded, total, fromCache: false }); }
  }
  onProgress?.({ fase, loaded, total: total || loaded, fromCache: false });
  // El Blob vive fuera del montón de JS: así no hay dos copias grandes a la vez en la pestaña.
  const blob = new Blob(partes, { type: tipo });
  partes.length = 0;
  if (c) { try { await c.put(url, new Response(blob, { headers: { 'content-type': tipo, 'content-length': String(blob.size) } })); } catch { /* sin espacio: seguimos sin caché */ } }
  return blob.arrayBuffer();
}

/** ¿Responde la URL? (HEAD; para elegir entre espejo local y origen remoto). */
export async function existe(url, signal) {
  try { const r = await fetch(url, { method: 'HEAD', signal, cache: 'no-store' }); return r.ok; } catch { return false; }
}

/** Borra los modelos guardados en la caché (todos o los que contengan `filtro` en la URL). */
export async function borrarCache(filtro = '') {
  if (typeof caches === 'undefined') return 0;
  const c = await caches.open(CACHE_MODELOS);
  let n = 0;
  for (const req of await c.keys()) if (!filtro || req.url.includes(filtro)) { await c.delete(req); n++; }
  return n;
}
