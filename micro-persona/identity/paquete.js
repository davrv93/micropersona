// Paquete .persona: exportar e importar un personaje completo (ZIP «store» + manifiesto con SHA-256).
// Contenido: identity.json, portrait.webp, latent.bin (opcional), voice.json, geometry.bin, motions/*.motion,
// visemes.bin, knowledge/*.md|txt (opcional) y manifest.json. Los modelos neuronales NO van dentro: se
// comparten entre personajes y se descargan aparte (voice.json dice cuál y con qué huella).
import { crearZip, leerZip } from './zip.js';
import { validarIdentidad, VOCES } from './identidad.js';
import { movimientosDePersonaje, validarMovimiento } from '../animation/motion-library.js';
import { serializarVisemas, leerVisemas } from '../animation/visemas-boca.js';

export const ESQUEMA_PAQUETE = 'micropersona/package@1';
const NOMBRES = /^(identity\.json|manifest\.json|portrait\.webp|latent\.bin|voice\.json|geometry\.bin|visemes\.bin|motions\/[a-z0-9-]{1,40}\.motion|knowledge\/[a-z0-9-]{1,40}\.(md|txt))$/;
const LIMITES = { 'portrait.webp': 4 << 20, 'latent.bin': 64 << 10, 'geometry.bin': 256 << 10, 'visemes.bin': 16 << 10, 'identity.json': 64 << 10, 'voice.json': 8 << 10, 'manifest.json': 64 << 10 };
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

async function sha256(bytes) {
  const h = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const json = (o) => enc.encode(JSON.stringify(o, null, 2) + '\n');
const u8 = (x) => (x instanceof Uint8Array ? x : new Uint8Array(x));

/** Datos de voz que describen (no incluyen) el modelo compartido. */
export function vozDe(identidad) {
  const v = VOCES[identidad.voice.voiceId];
  return { voiceId: identidad.voice.voiceId, provider: identidad.voice.provider, language: identidad.voice.language, speed: identidad.voice.speed, nombre: v?.nombre, licencia: v?.licencia, nota: 'El modelo de voz se comparte entre personajes y se descarga aparte.' };
}

/**
 * @param {{identidad:object, retrato:Uint8Array|ArrayBuffer, geometria:ArrayBuffer|Uint8Array, latente?:ArrayBuffer|Uint8Array,
 *   conocimiento?:{nombre:string, texto:string}[]}} p
 * @returns {Promise<Uint8Array>} bytes del archivo .persona
 */
export async function exportarPersona({ identidad, retrato, geometria, latente, conocimiento = [] }) {
  const v = validarIdentidad(identidad);
  if (!v.ok) throw new Error(`Identidad no válida: ${v.errores.join('; ')}`);
  const archivos = [
    ['identity.json', json(identidad)],
    ['portrait.webp', u8(retrato)],
    ['voice.json', json(vozDe(identidad))],
    ['geometry.bin', u8(geometria)],
    ['visemes.bin', u8(serializarVisemas())],
  ];
  if (latente) archivos.push(['latent.bin', u8(latente)]);
  for (const m of movimientosDePersonaje(identidad.motion?.seed ?? 0)) archivos.push([`motions/${m.profile.toLowerCase().replace(/_/g, '-')}.motion`, json(m)]);
  for (const k of conocimiento) {
    const nombre = String(k.nombre).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'nota';
    archivos.push([`knowledge/${nombre}.md`, enc.encode(String(k.texto))]);
  }
  const manifiesto = { schema: ESQUEMA_PAQUETE, synthetic: true, id: identidad.id, files: {} };
  for (const [n, d] of archivos) manifiesto.files[n] = { bytes: d.length, sha256: await sha256(d) };
  return crearZip([{ nombre: 'manifest.json', datos: json(manifiesto) }, ...archivos.map(([nombre, datos]) => ({ nombre, datos }))]);
}

/**
 * Importa y valida un .persona. Rechaza nombres no previstos, tamaños excesivos, huellas que no coinciden,
 * identidades no sintéticas o con campos desconocidos. Nunca ejecuta nada del paquete.
 * @returns {Promise<{identidad:object, retrato:Uint8Array, geometria:ArrayBuffer, latente:ArrayBuffer|null, movimientos:object[], visemas:object, conocimiento:{nombre:string,texto:string}[], avisos:string[]}>}
 */
export async function importarPersona(bytes) {
  const zip = leerZip(u8(bytes));
  for (const [n, d] of zip) {
    if (!NOMBRES.test(n)) throw new Error(`Archivo no permitido en el paquete: «${n}»`);
    const lim = LIMITES[n] ?? (n.startsWith('motions/') ? 32 << 10 : 256 << 10);
    if (d.length > lim) throw new Error(`«${n}» es demasiado grande`);
  }
  const leerJson = (n) => { const d = zip.get(n); if (!d) throw new Error(`Falta «${n}»`); try { return JSON.parse(dec.decode(d)); } catch { throw new Error(`«${n}» no es JSON válido`); } };
  const man = leerJson('manifest.json');
  if (man?.schema !== ESQUEMA_PAQUETE || man.synthetic !== true || typeof man.files !== 'object') throw new Error('Manifiesto no válido');
  for (const n of zip.keys()) if (n !== 'manifest.json' && !man.files[n]) throw new Error(`«${n}» no figura en el manifiesto`);
  for (const [n, f] of Object.entries(man.files)) {
    const d = zip.get(n);
    if (!d) throw new Error(`Falta «${n}»`);
    if (d.length !== f.bytes || (await sha256(d)) !== f.sha256) throw new Error(`La huella de «${n}» no coincide`);
  }
  const identidad = leerJson('identity.json');
  const v = validarIdentidad(identidad);
  if (!v.ok) throw new Error(`Identidad no válida: ${v.errores.join('; ')}`);
  if (man.id !== identidad.id) throw new Error('El manifiesto y la identidad no coinciden');
  const retrato = zip.get('portrait.webp');
  if (!retrato || !(retrato[0] === 0x52 && retrato[1] === 0x49 && retrato[8] === 0x57 && retrato[9] === 0x45)) throw new Error('portrait.webp no es una imagen WebP');
  const geo = zip.get('geometry.bin');
  if (!geo) throw new Error('Falta geometry.bin');
  const movimientos = [];
  for (const n of zip.keys()) if (n.startsWith('motions/')) {
    const m = leerJson(n); const e = validarMovimiento(m);
    if (e.length) throw new Error(`«${n}»: ${e.join('; ')}`);
    movimientos.push(m);
  }
  const visemas = leerVisemas(zip.get('visemes.bin').buffer.slice(0));
  const conocimiento = [...zip.keys()].filter((n) => n.startsWith('knowledge/')).map((n) => ({ nombre: n.slice(10), texto: dec.decode(zip.get(n)) }));
  const lat = zip.get('latent.bin');
  return { identidad, retrato, geometria: geo.buffer.slice(geo.byteOffset, geo.byteOffset + geo.byteLength), latente: lat ? lat.buffer.slice(0) : null, movimientos, visemas, conocimiento, avisos: v.avisos };
}
