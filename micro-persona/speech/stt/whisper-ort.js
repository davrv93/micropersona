// Adaptador de Whisper con Transformers.js 4.3.2 (Apache-2.0) sobre el ONNX Runtime Web 1.31.1 que ya trae
// MicroPersona (vendor/ort/). Transformers.js (versión «web») importa «onnxruntime-web/webgpu» y «onnxruntime-common»
// sin resolver; aquí se reescriben esos dos especificadores a vendor/ort/ort.wasm.min.mjs (los workers no admiten
// import maps). Así no se baja un segundo runtime (el .jsep.wasm de ~25 MB que Transformers.js pediría a jsDelivr).
// Corre dentro del worker de STT.

export class WhisperOrt {
  /**
   * @param {{transformersUrl:string, ortUrl:string, wasmPaths:string, host:string, plantilla:string,
   *   repo:string, revision:string, dtype:object, hilos?:number, idioma?:string, reemplazos?:{ruta:string, por:string}[],
   *   cargar:(url:string)=>Promise<ArrayBuffer>}} o  `cargar` baja cada archivo (con caché y progreso)
   */
  static async crear(o) {
    const ortUrl = new URL(o.ortUrl, self.location.href).href;   // absoluta: el módulo se importa desde un blob:
    const src = await (await fetch(o.transformersUrl)).text();
    const reescrito = src
      .replace(/from\s*["']onnxruntime-web\/webgpu["']/g, `from"${ortUrl}"`)
      .replace(/from\s*["']onnxruntime-common["']/g, `from"${ortUrl}"`);
    const url = URL.createObjectURL(new Blob([reescrito], { type: 'text/javascript' }));
    let T;
    try { T = await import(url); } finally { URL.revokeObjectURL(url); }
    const env = T.env;
    env.allowLocalModels = false;
    env.allowRemoteModels = true;
    env.remoteHost = o.host;
    env.remotePathTemplate = o.plantilla;
    env.useBrowserCache = false;     // la caché la lleva descarga.js (una sola copia, progreso en bytes reales)
    env.useWasmCache = false;
    env.fetch = async (u, init) => {
      let url = String(u);
      for (const r of o.reemplazos || []) if (url.endsWith('/' + r.ruta)) url = url.slice(0, -r.ruta.length) + r.por;
      try {
        const buf = await o.cargar(url);
        return new Response(buf, { status: 200, headers: { 'content-length': String(buf.byteLength) } });
      } catch (err) {
        if (/HTTP 404/.test(err.message)) return new Response(null, { status: 404, statusText: 'Not Found' });
        throw err;
      }
    };
    const onnx = env.backends.onnx;
    onnx.wasm.wasmPaths = new URL(o.wasmPaths, self.location.href).href;
    onnx.wasm.numThreads = o.hilos || 1;
    onnx.wasm.proxy = false;
    const asr = await T.pipeline('automatic-speech-recognition', o.repo, {
      revision: o.revision, dtype: o.dtype, device: 'wasm', session_options: o.opcionesSesion || {},
    });
    return new WhisperOrt(asr, o.idioma || 'spanish');
  }

  constructor(asr, idioma) { this.asr = asr; this.idioma = idioma; }

  /** @param {Float32Array} audio 16 kHz mono @returns {Promise<string>} */
  async transcribir(audio) {
    // Tope de tokens según la duración (~10 por segundo de habla): corta los bucles de repetición de Whisper,
    // que si no llegan a 448 tokens y tardan segundos.
    const max = Math.min(440, Math.ceil((audio.length / 16000) * 10) + 10);
    const r = await this.asr(audio, { language: this.idioma, task: 'transcribe', return_timestamps: false, max_new_tokens: max });
    return String(Array.isArray(r) ? r.map((x) => x.text).join(' ') : r.text).trim();
  }

  cancelar() { return false; }   // ONNX Runtime no puede interrumpir una inferencia en curso

  async liberar() { try { await this.asr?.dispose?.(); } catch { /* ya */ } this.asr = null; }
}
