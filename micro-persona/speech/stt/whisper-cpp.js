// Adaptador de whisper.cpp en WebAssembly (paquete @transcribe/shout 1.0.7, MIT — compilación de whisper.cpp con
// hilos y SIMD). Corre dentro del worker de STT. Necesita la página aislada (COOP/COEP) para usar hilos.
// API de shout (embind): init(archivo, dtw), transcribe(pcm, idioma, hilos, traducir, max_len, split_on_word,
// suppress_non_speech, token_timestamps) → callback Module.onTranscribed(resultado), cancel(), free().

export class WhisperCpp {
  /**
   * @param {{shoutUrl:string, modelo:ArrayBuffer, hilos?:number, idioma?:string}} o
   */
  static async crear({ shoutUrl, modelo, hilos = 1, idioma = 'es' }) {
    const { default: crearModulo } = await import(shoutUrl);
    const avisos = [];
    const Module = await crearModulo({
      // La memoria inicial (512 MB compartidos) viene fijada en el .wasm: es reserva virtual, la RSS crece al usarla.
      print: (t) => { if (avisos.length < 200) avisos.push(String(t)); }, printErr: (t) => { if (avisos.length < 200) avisos.push(String(t)); },
    });
    // Los hilos de whisper.cpp reenvían print/printErr/onAbort/onExit a este hilo: tienen que existir como funciones.
    const registrar = (t) => { if (avisos.length < 200) avisos.push(String(t)); };
    for (const k of ['print', 'printErr', 'onAbort', 'onExit']) if (typeof Module[k] !== 'function') Module[k] = registrar;
    const nombre = 'modelo.bin';
    Module.FS_createDataFile('/', nombre, new Uint8Array(modelo), true, true, true);
    Module.init(nombre, '');
    // El modelo ya está cargado en la memoria de whisper.cpp: se borra la copia del sistema de archivos virtual.
    try { Module.FS_unlink(nombre); } catch { /* ya */ }
    return new WhisperCpp(Module, hilos, idioma, avisos);
  }

  constructor(Module, hilos, idioma, avisos) {
    this.M = Module; this.hilos = hilos; this.idioma = idioma; this.avisos = avisos;
    this.pendiente = null;
    this.M.onTranscribed = (r) => { const p = this.pendiente; this.pendiente = null; p?.resolver(r); };
    this.M.onCanceled = () => { const p = this.pendiente; this.pendiente = null; p?.resolver(null); };
  }

  /**
   * @param {Float32Array} audio 16 kHz mono
   * @returns {Promise<string|null>} texto, o null si se canceló
   */
  transcribir(audio) {
    if (this.pendiente) return Promise.reject(new Error('whisper.cpp ya está transcribiendo.'));
    return new Promise((resolve, reject) => {
      this.pendiente = {
        resolver: (r) => {
          if (r == null) return resolve(null);
          try {
            const o = typeof r === 'string' ? JSON.parse(r) : r;
            const segs = o.transcription || o.segments || [];
            resolve(segs.map((s) => s.text).join('').trim());
          } catch (err) { reject(err); }
        },
      };
      try {
        // traducir=false, max_len=0, split_on_word=false, suppress_non_speech=true, token_timestamps=false
        this.M.transcribe(audio, this.idioma, this.hilos, false, 0, false, true, false);
      } catch (err) { this.pendiente = null; reject(err); }
    });
  }

  /** Pide abortar la transcripción en curso (whisper.cpp la corta en el siguiente punto de control). */
  cancelar() { try { return this.M.cancel(); } catch { return false; } }

  liberar() { try { this.M.free(); } catch { /* ya */ } this.M = null; }
}
