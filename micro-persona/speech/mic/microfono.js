// Micrófono de MicroPersona (hilo principal): permiso, AudioContext y AudioWorklet de captura.
// Las tramas de 16 kHz van directo del worklet al worker del VAD por un MessagePort (no tocan este hilo);
// aquí solo llega el nivel para el indicador discreto.

/** Restricciones por defecto: cancelación de eco, supresión de ruido y control de ganancia del navegador. */
export const RESTRICCIONES = { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };

export class Microfono {
  /**
   * @param {{restricciones?: MediaTrackConstraints, onNivel?: (d:{rms:number, muestra:number}) => void}} [o]
   */
  constructor({ restricciones = RESTRICCIONES, onNivel = null } = {}) {
    this.restricciones = restricciones;
    this.onNivel = onNivel;
    /** @type {MediaStream|null} */ this.stream = null;
    /** @type {AudioContext|null} */ this.ctx = null;
    /** @type {AudioWorkletNode|null} */ this.nodo = null;
    this.fuente = null;
    /** Momento (performance.now) en que se concedió el micrófono. */
    this.t0 = 0;
  }

  get activo() { return !!this.stream; }

  /**
   * Pide el permiso y arranca la captura. Llamar desde un gesto del usuario (clic) para que el AudioContext arranque.
   * @param {MessagePort} puertoTramas destino de las tramas (se transfiere al worklet)
   * @returns {Promise<{hz:number, ajustes: MediaTrackSettings}>}
   */
  async abrir(puertoTramas) {
    if (this.stream) throw new Error('El micrófono ya está abierto.');
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Este navegador no permite usar el micrófono aquí (hace falta https o localhost).');
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: this.restricciones, video: false });
    this.t0 = performance.now();
    try {
      // Frecuencia nativa del equipo: el worklet remuestrea a 16 kHz (crear el contexto a 16 kHz falla en Firefox
      // al conectar el micrófono).
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
      await this.ctx.audioWorklet.addModule(new URL('./captura-worklet.js', import.meta.url));
      this.fuente = this.ctx.createMediaStreamSource(this.stream);
      this.nodo = new AudioWorkletNode(this.ctx, 'mp-captura', {
        numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers',
        processorOptions: { trama: 512 },
      });
      this.nodo.port.onmessage = (e) => { if (e.data?.tipo === 'nivel' && this.onNivel) this.onNivel(e.data); };
      this.nodo.port.postMessage({ puerto: puertoTramas }, [puertoTramas]);
      this.fuente.connect(this.nodo);
      if (this.ctx.state !== 'running') await this.ctx.resume();
      const pista = this.stream.getAudioTracks()[0];
      pista.addEventListener('ended', () => this.onTerminada?.());
      return { hz: this.ctx.sampleRate, ajustes: pista.getSettings ? pista.getSettings() : {} };
    } catch (err) {
      this.cerrar();
      throw err;
    }
  }

  /** Detiene todas las pistas (el navegador apaga su indicador) y libera el contexto de audio. */
  cerrar() {
    try { this.nodo?.port.postMessage({ tipo: 'detener' }); } catch { /* ya cerrado */ }
    try { this.fuente?.disconnect(); } catch { /* ya */ }
    try { this.nodo?.disconnect(); } catch { /* ya */ }
    if (this.stream) for (const t of this.stream.getTracks()) t.stop();
    if (this.ctx && this.ctx.state !== 'closed') this.ctx.close().catch(() => {});
    this.stream = null; this.ctx = null; this.nodo = null; this.fuente = null;
  }
}
