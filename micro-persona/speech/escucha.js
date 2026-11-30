// Escucha de MicroPersona: micrófono (AudioWorklet, 16 kHz) → Silero VAD (worker) → Whisper local (worker).
// Eventos (CustomEvent.detail):
//   'estado'     {activo, modo, semiduplex, avatarHablando}
//   'nivel'      {rms}                                   ~15 por segundo mientras el micrófono está abierto
//   'voz-inicio' {t, duranteAvatar, turnoId, tVoz}       t = performance.now() de la detección; tVoz = captura estimada del inicio
//   'voz-fin'    {ms, audioSeg, duranteAvatar, turnoId, vozMs, motivo}   ms = duración del turno; audioSeg = audio que va al STT
//   'parcial'    {texto, turnoId, sttMs, eco?}           eco: true si coincide con lo que acaba de decir el personaje
//   'final'      {texto, sttMs, audioSeg, turnoId, duranteAvatar, esperaMs}
//   'descartado' {motivo, turnoId?, texto?}              motivo: muy-corto | sin-voz | semiduplex | eco | vacio | alucinacion | cancelado
//   'interrupcion' {turnoId, texto, t, msDesdeInicio}   (extra) un turno que empezó con el personaje hablando ya tiene
//                 texto propio (≥ palabrasInterrupcion palabras y no es eco): es el momento seguro de cortar LLM y voz.
//                 'voz-inicio' con duranteAvatar llega antes y sirve para la reacción visual o bajar el volumen.
//   'aviso'      {motivo:'eco-frecuente', sugerencia:'semiduplex', mensaje}   (extra) el micrófono oye al personaje a menudo
//   'error'      {mensaje}
// Uso:
//   const e = new Escucha({ modo: 'continuo' });
//   await e.cargar({ onProgress });          // bytes reales; fromCache si ya estaba guardado
//   boton.onclick = () => e.iniciar();       // desde un gesto del usuario
import { Microfono, RESTRICCIONES } from './mic/microfono.js';
import { VAD_DEFECTO } from './vad/detector.js';
import { MODELO_VAD, MODELOS_STT, STT_DEFECTO, bytesModelo } from './stt/modelos.js';
import { existe } from './stt/descarga.js';
import { esEco, similitudEco, esAlucinacion, palabras, recortarBucles } from './stt/texto.js';
import { WebSpeechSTT, AVISO_WEB_SPEECH } from './stt/web-speech.js';

export { VAD_DEFECTO, MODELOS_STT, AVISO_WEB_SPEECH };

const VENDOR = new URL('../vendor/', import.meta.url).href;
const MODELOS_LOCAL = new URL('../modelos/', import.meta.url).href;

/** Opciones de STT por defecto. */
export const STT_OPCIONES = Object.freeze({
  modelo: STT_DEFECTO,           // id de MODELOS_STT, o 'web-speech' (servicio remoto del navegador; apagado por defecto)
  hilos: 0,                      // 0 = automático (núcleos − 1, máximo 4)
  parciales: 'auto',             // true | false | 'auto' (se apagan si una transcripción tarda más de parcialMaxMs)
  parcialCadaMs: 1200,           // cada cuánto se transcribe el audio acumulado mientras se habla
  parcialMaxMs: 1500,
  parcialSilencioMs: 250,        // no se lanza un parcial si el turno ya lleva este silencio al final
  origen: 'auto',                // 'local' (espejo /micropersona/modelos/) | 'remoto' (revisión fijada) | 'auto'
  baseLocal: MODELOS_LOCAL,
  ecoVentanaMs: 2500,            // tras callar el personaje, un texto que repite lo suyo aún se toma como eco
  ahorroMemoria: false,          // ONNX Runtime sin optimizar el grafo: ~90 MB menos y ~40 % más lento (solo whisper-ort)
  parcialAvatarMs: 500,          // con el personaje hablando, primer parcial antes (para confirmar la interrupción por texto)
  palabrasInterrupcion: 3,       // palabras propias (no eco) que confirman una interrupción (Rosa también pedía 3)
  trigramasConfirmar: 0.55,      // un parcial que comparte más trigramas de letras con el personaje no confirma (eco mal transcrito)
  avisoEcoVeces: 2,              // tras tantos descartes por eco en 2 minutos se emite 'aviso' {motivo:'eco-frecuente'}
});

export class Escucha extends EventTarget {
  /**
   * @param {{vad?: Partial<typeof VAD_DEFECTO>, stt?: Partial<typeof STT_OPCIONES>, modo?: 'continuo'|'pulsar',
   *   microfono?: MediaTrackConstraints}} [o]  microfono: (extra) restricciones de getUserMedia; por defecto
   *   cancelación de eco, supresión de ruido y control de ganancia encendidos
   */
  constructor({ vad = {}, stt = {}, modo = 'continuo', microfono = null } = {}) {
    super();
    this.restricciones = microfono;
    this.cfgVad = { ...VAD_DEFECTO, ...vad };
    this.cfgStt = { ...STT_OPCIONES, ...stt };
    if (modo !== 'continuo' && modo !== 'pulsar') throw new Error(`Modo desconocido: ${modo}`);
    this.modo = modo;
    this.cargado = false;
    this.activo = false;
    this.avatarHablando = false;
    this.semiduplex = false;
    this.avatarHasta = -Infinity;       // performance.now() en que calló el personaje
    /** @type {{texto:string, t:number}[]} */ this.textosAvatar = [];
    this.turno = null;                  // turno abierto (la persona está hablando)
    /** @type {Map<number, any>} */ this.turnos = new Map();   // abiertos y cerrados que esperan su final
    this.cancelados = new Set();
    this.stt = null;                    // {id, turnoId, clase}
    /** @type {{turnoId:number, audio:Float32Array}[]} */ this.pendientes = [];
    this.ultimoSttMs = 0;
    this.seq = 0;
    this.reloj = Infinity;              // ms de época de la muestra 0 del micrófono
    this.mic = null; this.vadW = null; this.sttW = null; this.web = null;
    this.timer = null;
  }

  emitir(tipo, detail) { this.dispatchEvent(new CustomEvent(tipo, { detail })); }

  get usaWebSpeech() { return this.cfgStt.modelo === 'web-speech'; }

  /** Descripción del modelo de STT en uso (para la interfaz y los benchmarks). */
  get modeloStt() { return this.usaWebSpeech ? { id: 'web-speech', aviso: AVISO_WEB_SPEECH } : { id: this.cfgStt.modelo, ...MODELOS_STT[this.cfgStt.modelo] }; }

  async urlModelo(local, remoto, signal) {
    const o = this.cfgStt.origen;
    const urlLocal = new URL(local, this.cfgStt.baseLocal).href;
    if (o === 'local') return urlLocal;
    if (o === 'remoto') return remoto;
    return (await existe(urlLocal, signal)) ? urlLocal : remoto;
  }

  /**
   * Baja (o saca de la caché) y prepara el VAD y el STT. Primero el VAD (2,3 MB), después el STT (uno a la vez).
   * @param {{onProgress?:(p:{fase:string, loaded:number, total:number, fromCache:boolean})=>void, signal?:AbortSignal}} [o]
   */
  async cargar({ onProgress, signal } = {}) {
    if (this.cargado) return this.info;
    const abortar = () => { this.liberar(); };
    signal?.addEventListener('abort', abortar, { once: true });
    try {
      const info = {};
      // --- VAD
      this.vadW = new Worker(new URL('../workers/vad-worker.js', import.meta.url), { type: 'module', name: 'mp-vad' });
      const vadUrl = await this.urlModelo(MODELO_VAD.local, MODELO_VAD.remoto, signal);
      info.vad = await this.esperarListo(this.vadW, {
        tipo: 'cargar', ortUrl: VENDOR + 'ort/ort.wasm.min.mjs', wasmPaths: VENDOR + 'ort/', modeloUrl: vadUrl, config: this.cfgVad, modo: this.modo,
      }, onProgress, signal);
      info.vad.url = vadUrl;
      this.vadW.onmessage = (e) => this.alVad(e.data);
      // --- STT
      if (!this.usaWebSpeech) {
        const m = MODELOS_STT[this.cfgStt.modelo];
        if (!m) throw new Error(`Modelo de STT desconocido: ${this.cfgStt.modelo}`);
        const hilos = this.cfgStt.hilos || Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
        let urls = [], host = '', plantilla = '', reemplazos = [];
        if (m.motor === 'whisper-cpp') {
          urls = [await this.urlModelo(m.archivos[0].local, m.archivos[0].remoto, signal)];
        } else {
          const local = new URL(`stt/${m.repo}/`, this.cfgStt.baseLocal).href;
          const usarLocal = this.cfgStt.origen === 'local' || (this.cfgStt.origen === 'auto' && await existe(local + 'config.json', signal));
          host = usarLocal ? new URL('stt/', this.cfgStt.baseLocal).href : 'https://huggingface.co/';
          plantilla = usarLocal ? '{model}/' : '{model}/resolve/{revision}/';
          reemplazos = usarLocal ? (m.reemplazos || []) : [];   // los archivos convertidos solo están en el espejo propio
        }
        this.sttW = new Worker(new URL('../workers/stt-worker.js', import.meta.url), { type: 'module', name: 'mp-stt' });
        info.stt = await this.esperarListo(this.sttW, {
          tipo: 'cargar', modelo: { id: this.cfgStt.modelo, motor: m.motor, repo: m.repo, revision: m.revision, dtype: m.dtype },
          urls, host, plantilla, hilos, reemplazos, total: reemplazos.length ? bytesModelo(this.cfgStt.modelo) : bytesModelo(this.cfgStt.modelo, true),
          opcionesSesion: { ...(this.cfgStt.ahorroMemoria ? { graphOptimizationLevel: 'disabled' } : {}), ...(this.cfgStt.opcionesSesion || {}) }, // (integración) opciones de sesión extra
          vendor: { ortUrl: VENDOR + 'ort/ort.wasm.min.mjs', wasmPaths: VENDOR + 'ort/', shoutUrl: VENDOR + 'shout/shout.wasm.js', transformersUrl: VENDOR + 'transformers/transformers.web.min.js' },
        }, onProgress, signal);
        info.stt.hilos = hilos; info.stt.modelo = this.cfgStt.modelo;
        this.sttW.onmessage = (e) => this.alStt(e.data);
      } else {
        info.stt = { modelo: 'web-speech', aviso: AVISO_WEB_SPEECH, disponible: WebSpeechSTT.disponible() };
      }
      this.cargado = true;
      this.info = info;
      return info;
    } catch (err) {
      this.liberar();
      throw signal?.aborted ? new DOMException('Carga cancelada', 'AbortError') : err;
    } finally {
      signal?.removeEventListener('abort', abortar);
    }
  }

  esperarListo(w, msg, onProgress, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new DOMException('Carga cancelada', 'AbortError'));
      signal?.addEventListener('abort', () => reject(new DOMException('Carga cancelada', 'AbortError')), { once: true });
      w.onmessage = (e) => {
        const d = e.data;
        if (d.tipo === 'progreso') onProgress?.({ fase: d.fase, loaded: d.loaded, total: d.total, fromCache: d.fromCache });
        else if (d.tipo === 'listo') resolve(d);
        else if (d.tipo === 'error') reject(new Error(d.mensaje));
      };
      w.onerror = (e) => reject(new Error(e.message || 'No se pudo iniciar el worker.'));
      w.postMessage(msg);
    });
  }

  /** Abre el micrófono (pide permiso) y empieza a escuchar. Llamar desde un gesto del usuario. */
  async iniciar() {
    if (!this.cargado) throw new Error('Primero hay que llamar a cargar().');
    if (this.activo) return;
    const canal = new MessageChannel();
    this.vadW.postMessage({ tipo: 'reiniciar' });
    this.vadW.postMessage({ tipo: 'puerto', puerto: canal.port1 }, [canal.port1]);
    this.mic = new Microfono({ onNivel: (d) => this.emitir('nivel', { rms: d.rms }), ...(this.restricciones ? { restricciones: { ...RESTRICCIONES, ...this.restricciones } } : {}) });
    this.mic.onTerminada = () => { this.emitir('error', { mensaje: 'El micrófono se desconectó.' }); this.detener(); };
    try {
      this.infoMic = await this.mic.abrir(canal.port2);
    } catch (err) {
      this.mic = null;
      const m = err?.name === 'NotAllowedError' ? 'No hay permiso para usar el micrófono. Actívalo en el candado de la barra de direcciones, o escribe.'
        : err?.name === 'NotFoundError' ? 'No se encuentra un micrófono. Puedes escribir.' : `No se pudo abrir el micrófono: ${err?.message || err}`;
      this.emitir('error', { mensaje: m });
      throw new Error(m);
    }
    if (this.usaWebSpeech) {
      this.web = new WebSpeechSTT({
        onTexto: ({ texto }) => { if (this.turno && !this.turno.cerrado) this.emitir('parcial', { texto, turnoId: this.turno.id, sttMs: 0 }); },
        onError: (m) => this.emitir('error', { mensaje: m }),
      });
      try { this.web.iniciar(); } catch (err) { this.emitir('error', { mensaje: err.message }); }
    }
    this.activo = true;
    this.timer = setInterval(() => this.quizaParcial(), 150);
    this.emitirEstado();
  }

  /** Detiene el micrófono (todas las pistas: se apaga el indicador del navegador). Los modelos quedan cargados. */
  detener() {
    clearInterval(this.timer); this.timer = null;
    this.mic?.cerrar(); this.mic = null;
    this.web?.detener(); this.web = null;
    this.vadW?.postMessage({ tipo: 'reiniciar' });
    if (this.turnos.size) this.cancelarTurno();
    const estaba = this.activo;
    this.activo = false;
    if (estaba) { this.emitir('nivel', { rms: 0 }); this.emitirEstado(); }
  }

  /** Pulsar para hablar (solo en modo 'pulsar'). */
  pulsar(activo) {
    if (this.modo !== 'pulsar' || !this.activo) return;
    this.vadW.postMessage({ tipo: 'pulsar', activo: !!activo });
  }

  /** Cambia de modo en caliente ('continuo' | 'pulsar'). */
  setModo(modo) {
    if (modo !== 'continuo' && modo !== 'pulsar') throw new Error(`Modo desconocido: ${modo}`);
    this.modo = modo; this.vadW?.postMessage({ tipo: 'modo', modo });
    if (this.turnos.size) this.cancelarTurno();
    this.emitirEstado();
  }

  /** Ajusta umbrales del VAD en caliente. */
  configurarVad(cfg) { this.cfgVad = { ...this.cfgVad, ...cfg }; this.vadW?.postMessage({ tipo: 'config', config: cfg }); }

  /** El personaje empieza o deja de hablar: criterio estricto para interrumpir y filtro de eco. */
  setAvatarHablando(b) {
    b = !!b;
    if (b === this.avatarHablando) return;
    this.avatarHablando = b;
    if (!b) this.avatarHasta = performance.now(); else this.avatarHasta = Infinity;
    this.vadW?.postMessage({ tipo: 'avatar', hablando: b });
    this.emitirEstado();
  }

  /** Semidúplex: mientras habla el personaje se ignora el micrófono (para parlantes sin buena cancelación de eco). */
  setSemiduplex(b) { this.semiduplex = !!b; this.vadW?.postMessage({ tipo: 'semiduplex', activo: this.semiduplex }); this.emitirEstado(); }

  /** Texto que el personaje está diciendo (o acaba de decir): un final que lo repita se descarta como eco. */
  marcarTextoAvatar(texto) {
    const ahora = performance.now();
    this.textosAvatar = this.textosAvatar.filter((x) => ahora - x.t < 30000);
    if (texto) this.textosAvatar.push({ texto: String(texto), t: ahora });
  }

  /** Abandona el turno actual (el abierto y el que espera su transcripción): no saldrán más 'parcial' ni 'final' de él. */
  cancelarTurno() {
    for (const id of this.turnos.keys()) {
      this.cancelados.add(id);
      this.sttW?.postMessage({ tipo: 'cancelar', turnoId: id });
    }
    while (this.cancelados.size > 64) this.cancelados.delete(this.cancelados.values().next().value);
    this.pendientes = this.pendientes.filter((p) => !this.cancelados.has(p.turnoId));
    this.turnos.clear();
    this.web?.vaciar();
    this.turno = null;
  }

  /** Libera workers y modelos. */
  liberar() {
    this.detener();
    for (const w of [this.vadW, this.sttW]) { try { w?.postMessage({ tipo: 'liberar' }); } catch { /* ya */ } }
    const ws = [this.vadW, this.sttW];
    setTimeout(() => ws.forEach((w) => w?.terminate()), 200);
    this.vadW = null; this.sttW = null; this.cargado = false;
  }

  // ------------------------------------------------------------------ interno

  emitirEstado() { this.emitir('estado', { activo: this.activo, modo: this.modo, semiduplex: this.semiduplex, avatarHablando: this.avatarHablando }); }

  /** ms de época → performance.now() de este hilo. */
  local(tAbs) { return tAbs - performance.timeOrigin; }

  parcialesActivos() {
    const p = this.cfgStt.parciales;
    if (this.usaWebSpeech || p === false) return false;
    if (p === 'auto') return !this.ultimoSttMs || this.ultimoSttMs <= this.cfgStt.parcialMaxMs;
    return true;
  }

  quizaParcial() {
    const t = this.turno;
    if (!t || t.cerrado || this.stt || t.pidiendo || this.usaWebSpeech) return;
    const porConfirmar = t.duranteAvatar && !t.confirmado;     // estos parciales hacen falta aunque los demás estén apagados
    if (!porConfirmar && !this.parcialesActivos()) return;
    const cada = porConfirmar ? this.cfgStt.parcialAvatarMs : this.cfgStt.parcialCadaMs;
    if (performance.now() - (t.ultimoPedido || t.tInicio) < cada) return;
    t.pidiendo = true;
    t.ultimoPedido = performance.now();
    this.vadW.postMessage({ tipo: 'instantanea', turnoId: t.id });
  }

  enviarStt(clase, turnoId, audio) {
    const id = ++this.seq;
    this.stt = { id, turnoId, clase, t: performance.now() };
    this.sttW.postMessage({ tipo: 'transcribir', id, turnoId, clase, audio }, [audio.buffer]);
  }

  esEcoTurno(texto, turno) {
    const reciente = turno.duranteAvatar || (turno.tInicio - this.avatarHasta) < this.cfgStt.ecoVentanaMs;
    return reciente && this.textosAvatar.length > 0 && esEco(texto, this.textosAvatar.map((x) => x.texto));
  }

  alVad(d) {
    if (Number.isFinite(d.reloj)) this.reloj = d.reloj;
    switch (d.tipo) {
      case 'voz-inicio': {
        const tVoz = Number.isFinite(this.reloj) ? this.local(this.reloj + d.muestra / 16) : null;
        this.turno = { id: d.turnoId, duranteAvatar: d.duranteAvatar, confirmado: !d.duranteAvatar, tInicio: performance.now(), ultimoPedido: 0, cerrado: false, ultimoParcial: 0 };
        this.turnos.set(d.turnoId, this.turno);
        this.emitir('voz-inicio', { t: this.local(d.tAbs), duranteAvatar: d.duranteAvatar, turnoId: d.turnoId, tVoz });
        break;
      }
      case 'voz-fin': {
        const ms = Math.round((d.muestraFin - d.muestraIni) / 16);
        const audioSeg = +(d.audio.length / 16000).toFixed(3);
        const t = this.turnos.get(d.turnoId);
        if (this.turno && this.turno.id === d.turnoId) this.turno = null;
        this.emitir('voz-fin', { ms, audioSeg, duranteAvatar: d.duranteAvatar, turnoId: d.turnoId, vozMs: Math.round(d.vozMs), motivo: d.motivo, t: this.local(d.tAbs) });
        if (!t || this.cancelados.has(d.turnoId)) { this.emitir('descartado', { motivo: 'cancelado', turnoId: d.turnoId }); return; }
        t.cerrado = true; t.tFin = performance.now(); t.audioSeg = audioSeg;
        if (this.usaWebSpeech) { this.finalWebSpeech(t); return; }
        if (this.stt && this.stt.turnoId === t.id && this.stt.clase === 'parcial') this.sttW.postMessage({ tipo: 'cancelar', turnoId: t.id, clase: 'parcial' });
        if (this.stt) this.pendientes.push({ turnoId: t.id, audio: d.audio });
        else this.enviarStt('final', t.id, d.audio);
        break;
      }
      case 'descartado':
        if (this.turno && this.turno.id === d.turnoId) this.turno = null;
        this.turnos.delete(d.turnoId);
        this.emitir('descartado', { motivo: d.motivo, turnoId: d.turnoId });
        break;
      case 'instantanea': {
        const t = this.turno;
        if (t && t.id === d.turnoId) t.pidiendo = false;
        if (!d.audio || !t || t.id !== d.turnoId || t.cerrado || this.stt) return;
        // Si ya hay silencio al final, el turno probablemente termina: un parcial ahora retrasaría el final
        // (ONNX Runtime no puede cortar una inferencia). Se reintenta en el siguiente ciclo.
        if (d.silencioMs >= this.cfgStt.parcialSilencioMs && !(t.duranteAvatar && !t.confirmado)) { t.ultimoPedido = performance.now() - this.cfgStt.parcialCadaMs + 300; return; }
        this.enviarStt('parcial', t.id, d.audio);
        break;
      }
      case 'traza': this.traza = d; this.emitir('traza', d); break;
      case 'error': this.emitir('error', { mensaje: d.mensaje }); break;
    }
  }

  async finalWebSpeech(t) {
    const texto = await this.web?.tomar(1200) || '';
    if (this.cancelados.has(t.id)) return;
    this.cerrarTurno(t, texto, 0, 0);
  }

  alStt(d) {
    if (d.tipo === 'error') {
      if (this.stt && this.stt.id === d.id) this.stt = null;
      this.emitir('error', { mensaje: d.mensaje });
      this.siguienteStt();
      return;
    }
    if (d.tipo !== 'resultado') return;
    if (this.stt && this.stt.id === d.id) this.stt = null;
    if (d.texto != null && d.ms > 0) this.ultimoSttMs = d.ms;
    if (d.texto) d.texto = recortarBucles(d.texto);
    const t = this.turnos.get(d.turnoId);
    const vigente = !!t && !this.cancelados.has(d.turnoId);
    if (d.clase === 'parcial') {
      // parciales viejos o de un turno ya cerrado se descartan (el final llega enseguida)
      if (vigente && d.texto && !t.cerrado && d.id > t.ultimoParcial && !esAlucinacion(d.texto)) {
        t.ultimoParcial = d.id;
        const detalle = { texto: d.texto, turnoId: d.turnoId, sttMs: d.ms };
        if (this.esEcoTurno(d.texto, t)) detalle.eco = true;
        this.emitir('parcial', detalle);
        if (!t.confirmado) {
          // Más exigente que el filtro de eco del final: un eco mal transcrito («Claro, donde usan») no debe cortar al
          // personaje. Hace falta (1) no parecerse a lo que dice (trigramas < trigramasConfirmar), (2) ≥ palabrasInterrupcion
          // palabras y (3) estabilidad: el parcial anterior, tampoco eco, empezaba por la misma palabra (el habla real da
          // prefijos estables; el eco mal oído cambia de un parcial a otro). Si la duda era injusta, el final confirma igual.
          const w = palabras(d.texto);
          const sim = this.textosAvatar.length ? similitudEco(d.texto, this.textosAvatar.map((x) => x.texto)) : { trigramas: 0 };
          const limpio = !detalle.eco && sim.trigramas < this.cfgStt.trigramasConfirmar;
          if (limpio && w.length >= this.cfgStt.palabrasInterrupcion && t.primeraPrevia === w[0]) this.confirmar(t, d.texto);
          t.primeraPrevia = limpio ? w[0] : null;
        }
      }
    } else if (vigente && d.texto != null) {
      this.cerrarTurno(t, d.texto, d.ms, d.esperaMs, d.audioSeg);
    }
    this.siguienteStt();
  }

  cerrarTurno(t, texto, sttMs, esperaMs, audioSeg = t.audioSeg) {
    if (this.turno === t) this.turno = null;
    this.turnos.delete(t.id);
    const base = { turnoId: t.id, duranteAvatar: t.duranteAvatar };
    if (!texto || !texto.trim()) return this.emitir('descartado', { ...base, motivo: 'vacio', texto });
    if (esAlucinacion(texto)) return this.emitir('descartado', { ...base, motivo: 'alucinacion', texto });
    if (this.esEcoTurno(texto, t)) { this.emitir('descartado', { ...base, motivo: 'eco', texto }); return this.contarEco(); }
    if (!t.confirmado) this.confirmar(t, texto);
    this.emitir('final', { texto: texto.trim(), sttMs, audioSeg, turnoId: t.id, duranteAvatar: t.duranteAvatar, esperaMs });
  }

  /** Si el eco se repite, sugiere el modo semidúplex (parlantes sin buena cancelación de eco). */
  contarEco() {
    const ahora = performance.now();
    this.ecos = (this.ecos || []).filter((x) => ahora - x < 120000);
    this.ecos.push(ahora);
    if (!this.semiduplex && this.ecos.length >= this.cfgStt.avisoEcoVeces) {
      this.ecos = [];
      this.emitir('aviso', { motivo: 'eco-frecuente', sugerencia: 'semiduplex', mensaje: 'El micrófono está oyendo al personaje. Usa audífonos o activa «hablar por turnos».' });
    }
  }

  /** Interrupción confirmada por texto propio. */
  confirmar(t, texto) {
    t.confirmado = true;
    const ahora = performance.now();
    this.emitir('interrupcion', { turnoId: t.id, texto, t: ahora, msDesdeInicio: Math.round(ahora - t.tInicio) });
  }

  siguienteStt() {
    while (!this.stt && this.pendientes.length) {
      const p = this.pendientes.shift();
      if (!this.cancelados.has(p.turnoId)) this.enviarStt('final', p.turnoId, p.audio);
    }
  }

  /** Activa la traza de RMS y probabilidad por trama (solo benchmarks). */
  medir(activo) { this.vadW?.postMessage({ tipo: 'medir', activo }); }
}
