// ZIP mínimo (método 0, «store»), sin dependencias. Suficiente para el paquete .persona: los archivos pesados
// (WebP, binarios) ya van comprimidos y los JSON son pequeños. El lector solo acepta «store» y valida CRC-32.
const TABLA = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = TABLA[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const enc = new TextEncoder();
const FECHA_DOS = { hora: 0, dia: (2026 - 1980) << 9 | 11 << 5 | 28 }; // fija: el paquete es reproducible

/** @param {{nombre:string, datos:Uint8Array}[]} archivos @returns {Uint8Array} */
export function crearZip(archivos) {
  const partes = []; const central = []; let off = 0;
  for (const { nombre, datos } of archivos) {
    const n = enc.encode(nombre); const crc = crc32(datos);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint16(10, FECHA_DOS.hora, true); h.setUint16(12, FECHA_DOS.dia, true);
    h.setUint32(14, crc, true); h.setUint32(18, datos.length, true); h.setUint32(22, datos.length, true);
    h.setUint16(26, n.length, true); h.setUint16(28, 0, true);
    partes.push(new Uint8Array(h.buffer), n, datos);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true);
    c.setUint16(10, 0, true); c.setUint16(12, FECHA_DOS.hora, true); c.setUint16(14, FECHA_DOS.dia, true);
    c.setUint32(16, crc, true); c.setUint32(20, datos.length, true); c.setUint32(24, datos.length, true);
    c.setUint16(28, n.length, true); c.setUint32(42, off, true);
    central.push(new Uint8Array(c.buffer), n);
    off += 30 + n.length + datos.length;
  }
  const tamCentral = central.reduce((a, b) => a + b.length, 0);
  const fin = new DataView(new ArrayBuffer(22));
  fin.setUint32(0, 0x06054b50, true); fin.setUint16(8, archivos.length, true); fin.setUint16(10, archivos.length, true);
  fin.setUint32(12, tamCentral, true); fin.setUint32(16, off, true);
  const todo = [...partes, ...central, new Uint8Array(fin.buffer)];
  const out = new Uint8Array(todo.reduce((a, b) => a + b.length, 0));
  let p = 0; for (const x of todo) { out.set(x, p); p += x.length; }
  return out;
}

/**
 * Lee un ZIP «store». Límites contra paquetes malformados o abusivos.
 * @returns {Map<string, Uint8Array>}
 */
export function leerZip(bytes, { maxArchivos = 64, maxTotal = 32 << 20 } = {}) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (u8.length < 22 || u8.length > maxTotal) throw new Error('Tamaño de paquete no válido');
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 65535); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('No es un ZIP');
  const n = dv.getUint16(eocd + 10, true), tam = dv.getUint32(eocd + 12, true), ini = dv.getUint32(eocd + 16, true);
  if (n > maxArchivos) throw new Error(`Demasiados archivos (${n})`);
  if (ini + tam > eocd) throw new Error('Directorio central fuera de rango');
  const dec = new TextDecoder('utf-8', { fatal: true });
  const out = new Map(); let p = ini; let total = 0;
  for (let k = 0; k < n; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('Directorio central dañado');
    const metodo = dv.getUint16(p + 10, true), crc = dv.getUint32(p + 16, true), comp = dv.getUint32(p + 20, true), tamReal = dv.getUint32(p + 24, true);
    const ln = dv.getUint16(p + 28, true), le = dv.getUint16(p + 30, true), lc = dv.getUint16(p + 32, true), loc = dv.getUint32(p + 42, true);
    const nombre = dec.decode(u8.subarray(p + 46, p + 46 + ln));
    if (metodo !== 0 || comp !== tamReal) throw new Error(`«${nombre}» usa compresión no admitida`);
    if (dv.getUint32(loc, true) !== 0x04034b50) throw new Error(`Cabecera local dañada en «${nombre}»`);
    const datosIni = loc + 30 + dv.getUint16(loc + 26, true) + dv.getUint16(loc + 28, true);
    if (datosIni + comp > u8.length) throw new Error(`«${nombre}» fuera de rango`);
    const datos = u8.slice(datosIni, datosIni + comp);
    if (crc32(datos) !== crc) throw new Error(`CRC incorrecto en «${nombre}»`);
    total += comp; if (total > maxTotal) throw new Error('Paquete demasiado grande');
    if (out.has(nombre)) throw new Error(`Archivo repetido «${nombre}»`);
    out.set(nombre, datos);
    p += 46 + ln + le + lc;
  }
  return out;
}
