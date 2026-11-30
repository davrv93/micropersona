// Gestor de recursos (§22): carga EN SECUENCIA (un modelo pesado a la vez), con progreso REAL por componente
// —bytes descargados, total, si vino de caché, fase— y cancelación. Sin porcentajes inventados: si un
// componente no informa bytes, la interfaz muestra la fase, no una barra.
//   const g = new GestorRecursos();
//   g.registrar('voz', 'Voz del personaje', (onProgress, signal) => tts.load({ onProgress, signal }));
//   await g.cargarTodo({ signal });   g.addEventListener('progreso', …)

export class GestorRecursos extends EventTarget {
  constructor() { super(); /** @type {Map<string, any>} */ this.c = new Map(); this.orden = []; }

  registrar(id, nombre, cargar, { opcional = false } = {}) {
    if (!this.c.has(id)) this.orden.push(id);
    this.c.set(id, { id, nombre, cargar, opcional, estado: 'pendiente', fase: null, loaded: null, total: null, fromCache: null, ms: null, error: null });
  }

  get estado() { return this.orden.map((id) => { const { cargar, ...x } = this.c.get(id); return x; }); }

  _emitir() { this.dispatchEvent(new CustomEvent('progreso', { detail: this.estado })); }

  /** Carga un componente (si ya está listo no hace nada). */
  async cargar(id, { signal } = {}) {
    const x = this.c.get(id);
    if (!x) throw new Error(`Recurso desconocido: ${id}`);
    if (x.estado === 'listo') return;
    x.estado = 'cargando'; x.error = null; this._emitir();
    const t0 = performance.now();
    try {
      await x.cargar((p) => {
        x.fase = p?.fase ?? x.fase;
        if (p && 'loaded' in p) x.loaded = p.loaded;
        if (p && 'total' in p) x.total = p.total;
        if (p && 'fromCache' in p) x.fromCache = p.fromCache;
        this._emitir();
      }, signal);
      x.estado = 'listo'; x.ms = Math.round(performance.now() - t0); x.fase = 'listo';
    } catch (e) {
      x.estado = signal?.aborted || e?.name === 'AbortError' ? 'cancelado' : 'error';
      x.error = e?.message || String(e);
      this._emitir();
      throw e;
    }
    this._emitir();
  }

  /** Carga en orden los indicados (o todos los no opcionales), uno tras otro. */
  async cargarTodo({ ids, signal } = {}) {
    for (const id of ids || this.orden.filter((i) => !this.c.get(i).opcional)) {
      if (signal?.aborted) throw new DOMException('Cancelado', 'AbortError');
      await this.cargar(id, { signal });
    }
  }

  marcar(id, estado) { const x = this.c.get(id); if (x) { x.estado = estado; this._emitir(); } }
}

// Programador de tareas no críticas (§20, prioridad 6): precalentar frases, preparar el contexto del modelo,
// resumir. Solo corren cuando la persona está en reposo (sin audio, sin escucha activa, sin generación), una a
// la vez y canceladas en cuanto algo crítico empieza. Lo crítico (audio, animación, VAD, voz, transcripción)
// no pasa por aquí: tiene sus propios workers con hilos acotados.
export class ProgramadorReposo {
  constructor({ enReposo }) { this.enReposo = enReposo; this.cola = []; this.actual = null; this._t = null; }

  /** @param {string} nombre @param {(signal:AbortSignal)=>Promise<any>} fn */
  encolar(nombre, fn) { this.cola = this.cola.filter((t) => t.nombre !== nombre); this.cola.push({ nombre, fn }); this._revisar(); }

  /** Algo crítico empieza: se cancela lo que esté corriendo (volverá a la cola si se vuelve a pedir). */
  ceder() { if (this.actual) { this.actual.ctl.abort(); } }

  _revisar() {
    clearTimeout(this._t);
    if (this.actual || !this.cola.length) return;
    if (!this.enReposo()) { this._t = setTimeout(() => this._revisar(), 400); return; }
    const t = this.cola.shift(); const ctl = new AbortController();
    this.actual = { ...t, ctl };
    t.fn(ctl.signal).catch(() => {}).finally(() => { this.actual = null; this._revisar(); });
  }
}
