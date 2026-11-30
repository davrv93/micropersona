// AudioWorklet de captura del micrófono de MicroPersona.
// Mezcla a mono, remuestrea a 16 kHz (sinc con ventana, tabla de fases precalculada) y entrega tramas de
// 512 muestras (32 ms, lo que pide Silero VAD v5) por un MessagePort directo al worker del VAD, sin pasar por el
// hilo principal. Al hilo principal solo le manda el nivel (RMS) ~15 veces por segundo para el indicador.
// Mensajes que recibe por this.port: {puerto: MessagePort} (destino de las tramas), {tipo: 'detener'}.

const SALIDA_HZ = 16000;
const FASES = 128;          // resolución de la fase fraccionaria
const MEDIO = 16;           // medio ancho del núcleo, en muestras de entrada (32 coeficientes)

class CapturaMP extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.tramaN = o.trama || 512;
    this.ratio = sampleRate / SALIDA_HZ;   // muestras de entrada por muestra de salida
    this.directo = Math.abs(this.ratio - 1) < 1e-9;
    if (!this.directo) this.prepararNucleo();
    // historial circular de entrada (potencia de 2)
    this.hist = new Float32Array(8192); this.mask = 8191;
    this.nIn = 0;                          // muestras de entrada recibidas (índice absoluto)
    this.tSal = MEDIO;                     // posición absoluta (en entrada) de la próxima muestra de salida
    this.trama = new Float32Array(this.tramaN); this.llenas = 0;
    this.muestra = 0;                      // índice absoluto (16 kHz) de la primera muestra de la trama en curso
    this.salida = null;
    this.activo = true;
    this.port.onmessage = (e) => {
      const d = e.data || {};
      if (d.puerto) this.salida = d.puerto;
      if (d.tipo === 'detener') { this.activo = false; this.salida = null; }
    };
  }

  /** Núcleo sinc con ventana de Blackman, corte a 0,45 × 16 kHz (antialias), tabulado en FASES fases. */
  prepararNucleo() {
    const corte = Math.min(1, 1 / this.ratio) * 0.9;   // fracción de la Nyquist de entrada
    const n = 2 * MEDIO;
    this.tabla = new Float32Array((FASES + 1) * n);
    for (let f = 0; f <= FASES; f++) {
      const frac = f / FASES;
      let suma = 0;
      for (let k = 0; k < n; k++) {
        const t = k - MEDIO + 1 - frac;                 // distancia de la muestra k a la posición buscada
        const x = Math.PI * corte * t;
        const sinc = t === 0 ? 1 : Math.sin(x) / x;
        const w = Math.abs(t) >= MEDIO ? 0 : 0.42 + 0.5 * Math.cos(Math.PI * t / MEDIO) + 0.08 * Math.cos(2 * Math.PI * t / MEDIO);
        const v = corte * sinc * w;
        this.tabla[f * n + k] = v; suma += v;
      }
      for (let k = 0; k < n; k++) this.tabla[f * n + k] /= suma;   // ganancia unitaria en continua
    }
  }

  emitir(v) {
    this.trama[this.llenas++] = v;
    if (this.llenas < this.tramaN) return;
    const t = this.trama;
    if (this.salida) {
      this.salida.postMessage({ tipo: 'trama', muestra: this.muestra, datos: t }, [t.buffer]);
    }
    this.muestra += this.tramaN;
    this.trama = new Float32Array(this.tramaN); this.llenas = 0;
  }

  process(inputs) {
    if (!this.activo) return false;
    const entrada = inputs[0];
    if (!entrada || entrada.length === 0 || !entrada[0]) return true;
    const n = entrada[0].length, canales = entrada.length;
    let energia = 0, cuenta = 0;
    for (let i = 0; i < n; i++) {
      let v = 0;
      for (let c = 0; c < canales; c++) v += entrada[c][i];
      v /= canales;
      energia += v * v; cuenta++;
      if (this.directo) { this.emitir(v); continue; }
      this.hist[this.nIn & this.mask] = v;
      this.nIn++;
      // produce todas las salidas cuyo núcleo ya está completo
      while (Math.floor(this.tSal) + MEDIO < this.nIn) {
        const base = Math.floor(this.tSal);
        const frac = this.tSal - base;
        const fase = Math.round(frac * FASES);
        const off = fase * 2 * MEDIO;
        let acc = 0;
        const i0 = base - MEDIO + 1;
        for (let k = 0; k < 2 * MEDIO; k++) acc += this.hist[(i0 + k) & this.mask] * this.tabla[off + k];
        this.emitir(acc);
        this.tSal += this.ratio;
      }
    }
    // nivel para el indicador (RMS de la entrada nativa), ~15 Hz
    this.acumE = (this.acumE || 0) + energia; this.acumN = (this.acumN || 0) + cuenta;
    if (this.acumN >= sampleRate / 15) {
      this.port.postMessage({ tipo: 'nivel', rms: Math.sqrt(this.acumE / this.acumN), muestra: this.muestra + this.llenas });
      this.acumE = 0; this.acumN = 0;
    }
    return true;
  }
}

registerProcessor('mp-captura', CapturaMP);
