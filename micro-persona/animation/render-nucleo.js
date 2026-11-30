// Núcleo del renderizador de retratos, independiente del hilo: lo usa el worker (workers/render-worker.js)
// y, como respaldo o para medir con limitación de CPU (Chrome no limita la CPU de los workers por CDP),
// el propio hilo principal. Un objeto por lienzo.
import { construirMalla } from './render-malla.js';
import { crearRetargeting, aplicarPose } from './retargeting-retrato.js';
import { crearRaster, rasterizarPixel, rasterizarCanvas2D, dibujarMalla } from './render-raster.js';

export class NucleoRetrato {
  /**
   * @param {CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D} ctx  contexto 2D del lienzo de salida (CPU: willReadFrequently)
   * @param {number} size
   * @param {'pixel'|'canvas2d'} [metodo='pixel']
   */
  constructor(ctx, size, metodo = 'pixel') {
    this.ctx = ctx; this.size = size; this.metodo = metodo;
    this.malla = null; this.rt = null; this.raster = null; this.fuente = null; this.verMallaActiva = false; this.ultimaPose = {};
  }

  /**
   * @param {ImageBitmap} bmp  retrato (se reescala a size×size si hace falta)
   * @param {{width:number,height:number,landmarks:Float32Array}} geometria
   */
  cargar(bmp, geometria) {
    const t0 = performance.now(), size = this.size;
    if (bmp.width !== size || bmp.height !== size) {
      const oc = new OffscreenCanvas(size, size), c = oc.getContext('2d');
      c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high'; c.drawImage(bmp, 0, 0, size, size);
      bmp.close?.(); bmp = oc.transferToImageBitmap();
    }
    const oc = new OffscreenCanvas(size, size), c = oc.getContext('2d', { willReadFrequently: true });
    c.drawImage(bmp, 0, 0);
    const datos = c.getImageData(0, 0, size, size);
    this.fuente?.close?.(); this.fuente = bmp;
    this.malla = construirMalla(geometria, size, size);
    this.rt = crearRetargeting(this.malla);
    this.raster = crearRaster(this.malla, datos);
    this.redibujarBase();
    const m = this.malla;
    return { ...m.info, ms: Math.round(performance.now() - t0), marco: { iod: m.marco.iod, anchoBoca: m.marco.anchoBoca, anchoCara: m.marco.anchoCara, altoCara: m.marco.altoCara } };
  }

  /** Fondo (imagen original completa) — una sola vez, o al cambiar de método. */
  redibujarBase() {
    if (!this.raster) return;
    this.raster.out.set(this.raster.src); this.raster.sucio = null;
    this.ctx.setTransform(1, 0, 0, 1, 0, 0);
    this.ctx.putImageData(this.raster.img, 0, 0);
  }

  /** Dibuja un fotograma para la pose. @returns {{ms:number, msPose:number, pixeles:number, activos:number, plegados:number}} */
  dibujar(pose = {}) {
    if (!this.raster) return null;
    this.ultimaPose = pose;
    const t0 = performance.now();
    const d = aplicarPose(this.rt, pose);
    const t1 = performance.now();
    const { ctx, raster, malla } = this;
    let r;
    if (this.verMallaActiva) {
      raster.sucio = [0, 0, malla.W, malla.H];
      r = rasterizarPixel(raster, malla, d, this.rt.zOut);
      ctx.putImageData(raster.img, 0, 0);
      dibujarMalla(ctx, malla, d);
    } else if (this.metodo === 'canvas2d') {
      r = rasterizarCanvas2D(raster, ctx, this.fuente, malla, d);
    } else {
      r = rasterizarPixel(raster, malla, d, this.rt.zOut);
      if (r.rect) ctx.putImageData(raster.img, 0, 0, r.rect[0], r.rect[1], r.rect[2], r.rect[3]);
    }
    return { ms: performance.now() - t0, msPose: t1 - t0, pixeles: r.pixeles || 0, activos: r.activos || 0, plegados: r.plegados || 0 };
  }

  usarMetodo(metodo) { this.metodo = metodo; this.redibujarBase(); }
  verMalla(v) { this.verMallaActiva = !!v; this.redibujarBase(); if (this.raster) this.dibujar(this.ultimaPose); }
  liberar() { this.fuente?.close?.(); this.fuente = null; this.malla = this.rt = this.raster = null; }
}
