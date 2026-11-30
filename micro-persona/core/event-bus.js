// Bus de eventos mínimo y síncrono. Los oyentes que fallan no tumban al emisor: el error se reenvía a 'error'.
//   const bus = new EventBus();
//   const off = bus.on('state:changed', (d) => …);   off();
//   bus.on('*', (tipo, d) => …)                      // todos los eventos (registro, SDK)
export class EventBus {
  constructor() { /** @type {Map<string, Set<Function>>} */ this._o = new Map(); }

  on(tipo, fn) {
    if (!this._o.has(tipo)) this._o.set(tipo, new Set());
    this._o.get(tipo).add(fn);
    return () => this.off(tipo, fn);
  }

  once(tipo, fn) {
    const off = this.on(tipo, (...a) => { off(); fn(...a); });
    return off;
  }

  off(tipo, fn) { this._o.get(tipo)?.delete(fn); }

  emit(tipo, detalle) {
    for (const fn of [...(this._o.get(tipo) || [])]) this._llamar(fn, tipo, [detalle]);
    for (const fn of [...(this._o.get('*') || [])]) this._llamar(fn, tipo, [tipo, detalle]);
  }

  /** Espera el próximo evento `tipo` que cumpla `filtro` (o rechaza al vencer `ms`). */
  esperar(tipo, filtro = () => true, ms = 30000) {
    return new Promise((res, rej) => {
      const t = setTimeout(() => { off(); rej(new Error(`Tiempo agotado esperando ${tipo}`)); }, ms);
      const off = this.on(tipo, (d) => { if (filtro(d)) { clearTimeout(t); off(); res(d); } });
    });
  }

  _llamar(fn, tipo, args) {
    try { fn(...args); } catch (e) {
      if (tipo !== 'error') this.emit('error', { origen: tipo, mensaje: e?.message || String(e), error: e });
      else console.error(e);
    }
  }

  limpiar() { this._o.clear(); }
}
