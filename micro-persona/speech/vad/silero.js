// Silero VAD v5 (ONNX, MIT, snakers4/silero-vad) sobre ONNX Runtime Web. Corre en el worker del VAD.
// Interfaz del modelo v5: input [1, 64+512] float32 (64 muestras de contexto de la trama anterior + 512 nuevas),
// state [2, 1, 128] float32, sr int64 → output [1, 1] (probabilidad de voz), stateN.
// El contexto de 64 muestras sigue a `OnnxWrapper.__call__` de silero-vad (utils_vad.py) y al envoltorio
// de @ricky0123/vad-web (ISC), que hace lo mismo.

const CONTEXTO = 64;

export class Silero {
  /**
   * @param {any} ort módulo de onnxruntime-web
   * @param {ArrayBuffer|Uint8Array} bytes el .onnx
   */
  static async crear(ort, bytes) {
    const sesion = await ort.InferenceSession.create(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), {
      executionProviders: ['wasm'], graphOptimizationLevel: 'all',
    });
    return new Silero(ort, sesion);
  }

  constructor(ort, sesion) {
    this.ort = ort;
    this.sesion = sesion;
    this.sr = new ort.Tensor('int64', BigInt64Array.from([16000n]), [1]);
    this.entrada = new Float32Array(CONTEXTO + 512);
    this.reiniciar();
  }

  reiniciar() {
    this.estado = new this.ort.Tensor('float32', new Float32Array(2 * 128), [2, 1, 128]);
    this.entrada.fill(0);
  }

  /** @param {Float32Array} trama 512 muestras a 16 kHz @returns {Promise<number>} probabilidad de voz */
  async prob(trama) {
    const x = this.entrada;
    x.copyWithin(0, x.length - CONTEXTO);   // contexto = cola de la trama anterior
    x.set(trama, CONTEXTO);
    const t = new this.ort.Tensor('float32', x.slice(), [1, x.length]);
    const out = await this.sesion.run({ input: t, state: this.estado, sr: this.sr });
    this.estado = out.stateN;
    return out.output.data[0];
  }

  async liberar() {
    try { await this.sesion.release(); } catch { /* ya liberada */ }
  }
}
