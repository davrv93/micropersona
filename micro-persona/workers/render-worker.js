// Worker de render del retrato: es dueño del lienzo visible (OffscreenCanvas transferido) y dibuja un
// fotograma por pose con la deformación afín por triángulos en CPU (animation/render-nucleo.js). Sin WebGL.
//
// Mensajes de entrada:
//   {tipo:'init', canvas: OffscreenCanvas, size, metodo:'pixel'|'canvas2d'}   → {tipo:'init-ok'}
//   {tipo:'cargar', imagen: ImageBitmap, geometria:{width,height,landmarks}}  → {tipo:'cargado', info}
//   {tipo:'pose', id, pose}                → {tipo:'frame', id, ms, msPose, pixeles, activos, plegados}
//   {tipo:'metodo', metodo}                → {tipo:'metodo-ok'}
//   {tipo:'malla', visible}                → {tipo:'malla-ok'} (superpone las aristas; depuración)
//   {tipo:'capturar'}                      → {tipo:'captura', blob}
import { NucleoRetrato } from '../animation/render-nucleo.js';

let canvas = null, nucleo = null;

self.onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.tipo === 'init') {
      canvas = m.canvas; canvas.width = m.size; canvas.height = m.size;
      // willReadFrequently: contexto 2D respaldado en CPU (sin aceleración por GPU)
      nucleo = new NucleoRetrato(canvas.getContext('2d', { alpha: false, willReadFrequently: true }), m.size, m.metodo || 'pixel');
      self.postMessage({ tipo: 'init-ok' });
    } else if (m.tipo === 'cargar') {
      self.postMessage({ tipo: 'cargado', info: nucleo.cargar(m.imagen, m.geometria) });
    } else if (m.tipo === 'pose') {
      const r = nucleo.dibujar(m.pose || {});
      self.postMessage(r ? { tipo: 'frame', id: m.id, ...r } : { tipo: 'frame', id: m.id, ms: 0, omitido: true });
    } else if (m.tipo === 'metodo') {
      nucleo.usarMetodo(m.metodo); self.postMessage({ tipo: 'metodo-ok', metodo: m.metodo });
    } else if (m.tipo === 'malla') {
      nucleo.verMalla(m.visible); self.postMessage({ tipo: 'malla-ok' });
    } else if (m.tipo === 'capturar') {
      self.postMessage({ tipo: 'captura', blob: await canvas.convertToBlob({ type: 'image/png' }) });
    } else if (m.tipo === 'liberar') {
      nucleo?.liberar(); self.postMessage({ tipo: 'liberado' });
    }
  } catch (err) {
    self.postMessage({ tipo: 'error', mensaje: String(err?.stack || err?.message || err), id: m.id });
  }
};
