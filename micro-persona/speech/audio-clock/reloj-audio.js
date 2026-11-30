// Reloj maestro de audio (§14) y cola de reproducción de la voz.
// El AudioContext es el reloj: cada frase se programa a continuación de la anterior en tiempo de contexto, y la
// boca consulta la posición REAL de salida (getOutputTimestamp: qué muestra está sonando en este performance.now()).
// No hay temporizadores propios que acumulen desfase: si el audio se detiene, la posición se detiene y la boca
// también. Se detectan las subcargas (la frase siguiente no llegó a tiempo) y se mide la deriva entre relojes.
//
//   const reloj = new RelojAudio();
//   reloj.encolar({ pcm, sampleRate, visemes, words, turnId, idx, texto });
//   reloj.posicion()  // {turnId, idx, t, segmento, sonando}
//   reloj.cancelar()  // corta en seco (barge-in)
//   eventos: 'inicio' {segmento}, 'fin' {segmento}, 'vacio' {turnId}, 'subcarga' {turnId, esperaMs}
export class RelojAudio extends EventTarget {
  /** @param {{contexto?:AudioContext, margenInicial?:number, volumen?:number}} [o] */
  constructor({ contexto, margenInicial = 0.06, volumen = 0.9 } = {}) {
    super();
    this.ctx = contexto || new AudioContext({ latencyHint: 'interactive' });
    this.gain = this.ctx.createGain();
    this.gain.gain.value = volumen;
    this.gain.connect(this.ctx.destination);
    this.margen = margenInicial;
    /** @type {any[]} */ this.segmentos = [];
    this.finProgramado = 0;
    this.turnoAbierto = null; // turnId con más frases por venir
    this.subcargas = 0; this.derivaMaxMs = 0;
    this._t0 = null;
  }

  async reanudar() { if (this.ctx.state !== 'running') await this.ctx.resume(); }

  set volumen(v) { this.gain.gain.setTargetAtTime(Math.max(0, Math.min(1, v)), this.ctx.currentTime, 0.02); }
  get volumen() { return this.gain.gain.value; }

  /** Tiempo de contexto que está sonando ahora mismo (o en `perfMs`). */
  tiempoSalida(perfMs = performance.now()) {
    const ts = this.ctx.getOutputTimestamp?.();
    if (ts && ts.performanceTime > 0) return ts.contextTime + (perfMs - ts.performanceTime) / 1000;
    return this.ctx.currentTime - (this.ctx.outputLatency || this.ctx.baseLatency || 0);
  }

  /**
   * Programa una frase. Devuelve el segmento con sus tiempos de contexto.
   * @param {{pcm:Float32Array, sampleRate:number, visemes:any[], words?:any[], turnId:any, idx:number, texto?:string, timing?:string}} f
   */
  encolar(f) {
    const ahora = this.ctx.currentTime;
    const buf = this.ctx.createBuffer(1, f.pcm.length, f.sampleRate);
    buf.copyToChannel(f.pcm, 0);
    const src = this.ctx.createBufferSource();
    src.buffer = buf; src.connect(this.gain);
    const vacio = this.finProgramado <= ahora + 0.005;
    if (vacio && this.segmentos.some((s) => s.turnId === f.turnId && s.terminado)) {
      // la frase anterior de este turno ya terminó: hubo hueco (subcarga)
      const esperaMs = Math.round((ahora - this.finProgramado) * 1000);
      this.subcargas++;
      this.dispatchEvent(new CustomEvent('subcarga', { detail: { turnId: f.turnId, idx: f.idx, esperaMs } }));
    }
    const inicio = vacio ? ahora + this.margen : this.finProgramado;
    const seg = { ...f, pcm: undefined, src, inicio, fin: inicio + buf.duration, duracion: buf.duration, iniciado: false, terminado: false };
    src.start(inicio);
    this.finProgramado = seg.fin;
    this.turnoAbierto = f.turnId;
    src.onended = () => { seg.terminado = true; this._revisar(); };
    this.segmentos.push(seg);
    this._revisar();
    return seg;
  }

  /** Posición real: qué segmento suena y en qué segundo de su audio. */
  posicion(perfMs = performance.now()) {
    const tc = this.tiempoSalida(perfMs);
    for (const s of this.segmentos) {
      if (tc >= s.inicio && tc < s.fin && !s.cancelado) return { turnId: s.turnId, idx: s.idx, t: tc - s.inicio, segmento: s, sonando: true, tc };
    }
    return { turnId: null, idx: -1, t: 0, segmento: null, sonando: false, tc };
  }

  /** Emite inicio/fin de segmentos según el reloj de salida. Llamar en cada fotograma. */
  _revisar(perfMs = performance.now()) {
    const tc = this.tiempoSalida(perfMs);
    for (const s of this.segmentos) {
      if (!s.iniciado && !s.cancelado && tc >= s.inicio) { s.iniciado = true; s.perfInicio = perfMs; this.dispatchEvent(new CustomEvent('inicio', { detail: { segmento: s } })); }
      if (s.iniciado && !s.finEmitido && (tc >= s.fin || s.terminado)) {
        s.finEmitido = true;
        this.dispatchEvent(new CustomEvent('fin', { detail: { segmento: s } }));
      }
    }
    const antes = this.segmentos.length;
    this.segmentos = this.segmentos.filter((s) => !(s.finEmitido && tc - s.fin > 2));
    if (antes && this.segmentos.every((s) => s.finEmitido || s.cancelado) && this._ultimoVacio !== this.finProgramado) {
      this._ultimoVacio = this.finProgramado;
      this.dispatchEvent(new CustomEvent('vacio', { detail: { turnId: this.turnoAbierto } }));
    }
  }

  tick(perfMs = performance.now()) { this._revisar(perfMs); this._deriva(perfMs); }

  /**
   * Deriva entre el reloj de audio y el de la página: (avance del audio) − (avance de performance.now()) desde
   * que el contexto empezó a correr. La boca no la acumula (lee getOutputTimestamp en cada fotograma); se mide
   * para el informe y para detectar un contexto suspendido o que se atasca.
   */
  _deriva(perfMs) {
    if (this.ctx.state !== 'running') { this._t0 = null; return; }
    const tc = this.tiempoSalida(perfMs);
    if (!this._t0) { this._t0 = { tc, p: perfMs }; return; }
    const d = ((tc - this._t0.tc) - (perfMs - this._t0.p) / 1000) * 1000;
    this.derivaMs = d; this.derivaMaxMs = Math.max(this.derivaMaxMs, Math.abs(d));
  }

  /** Segundos de audio programado que aún no ha sonado (para la contrapresión del TTS). */
  colchon(perfMs = performance.now()) { return Math.max(0, this.finProgramado - this.tiempoSalida(perfMs)); }

  /** Corta todo lo programado (o solo un turno). Devuelve los ms que tardó en quedar en silencio. */
  cancelar(turnId = null) {
    const t0 = performance.now();
    for (const s of this.segmentos) {
      if (turnId != null && s.turnId !== turnId) continue;
      s.cancelado = true;
      try { s.src.onended = null; s.src.stop(); s.src.disconnect(); } catch {}
      if (s.iniciado && !s.finEmitido) { s.finEmitido = true; this.dispatchEvent(new CustomEvent('fin', { detail: { segmento: s, cancelado: true } })); }
    }
    this.segmentos = this.segmentos.filter((s) => !s.cancelado);
    this.finProgramado = this.segmentos.length ? Math.max(...this.segmentos.map((s) => s.fin)) : 0;
    if (!this.segmentos.length) this.turnoAbierto = null;
    return performance.now() - t0;
  }

  async cerrar() { this.cancelar(); try { await this.ctx.close(); } catch {} }
}
