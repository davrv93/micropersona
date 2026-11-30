// Orquestador de la persona: coordina identidad, rostro, movimiento, voz, escucha, conversación, memoria y
// estados. Es el núcleo del SDK (sdk/micropersona.js) y de la interfaz (ui/app.js).
//
// Flujo de un turno: mensaje (texto o transcripción final) → moderación de entrada → LLM en streaming →
// segmentador de frases → moderación de salida → TTS por frase (worker, con contrapresión) → cola del reloj de
// audio → la boca lee la posición real del audio en cada fotograma. Cada turno tiene un id: lo que llega de
// un turno cancelado se descarta en cada etapa. Una interrupción corta LLM, síntesis pendiente y audio.
//
// Prioridades (§20): audio (AudioContext) > animación (worker de render) > VAD > voz de la frase siguiente >
// transcripción > tareas de reposo (ProgramadorReposo). Hilos acotados por componente (no compiten por todos).
import { EventBus } from './event-bus.js';
import { MaquinaEstados, DEF_ESTADOS } from './state-machine.js';
import { GestorRecursos, ProgramadorReposo } from './recursos.js';
import { MezcladorMovimiento } from '../animation/motion-mixer.js';
import { RelojAudio } from '../speech/audio-clock/reloj-audio.js';
import { KokoroEngine, KOKORO } from '../speech/tts/kokoro-engine.js';

/** Variante de Kokoro por defecto (decidida con benchmarks/kokoro-bench.mjs; ver estado-P.md). */
export const VOZ_CUANT_DEFECTO = 'q8';
import { LocalLlmProvider, recommendedConfig, MODELO_POR_DEFECTO } from '../conversation/providers/local-llm.js';
import { ResolverProveedor } from '../conversation/proveedores.js';
import { Segmentador } from '../conversation/segmentador.js';
import { construirMensajes, saludoInicial, promptSistema, conGuion } from '../conversation/prompt.js';
import { responderDesdeFicha, verificarFrase, permitidosDe, NO_TENGO } from '../conversation/ficha.js';
import { MemoriaUsuario, enrutarDialogo, esRepeticion, seApropia } from '../conversation/dialogo.js';
import { extraerEtiqueta, reaccionHeuristica } from '../conversation/reacciones.js';
import { sentimientoUsuario, sentimientoRespuesta } from '../conversation/sentimiento.js';
import { moderarEntrada, moderarSalida, RESPUESTA_AUTOLESION } from '../safety/moderacion.js';
import { MemoriaSesion } from '../memory/memoria.js';
import { nombreCompleto } from '../identity/identidad.js';

/** Frases cortas que el personaje puede tener ya sintetizadas (opción; el frente V mide si compensa). */
export const MULETILLAS = Object.freeze(['Entiendo.', 'Buena pregunta.', 'Déjame pensarlo.', 'Claro.']);

const ahora = () => performance.now();
const q = (arr, f) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(f * s.length))]; };

async function existe(url) {
  try { const r = await fetch(url, { method: 'HEAD' }); return r.ok; } catch { return false; }
}

/** ¿La frase repite lo que respondió la persona? (≥ 50 % de sus palabras de 4+ letras ya estaban en la respuesta) */
export function repite(frase, respuesta) {
  const pal = (t) => new Set((String(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').match(/[a-zñ]{4,}/g) || []));
  const a = pal(frase), b = pal(respuesta);
  if (a.size < 3) return false;
  let comun = 0; for (const w of a) if (b.has(w)) comun++;
  return comun / a.size >= 0.5;
}

/** Parte una frase fija en cláusulas (en comas o puntos) para que la primera suene antes. */
export function partirFrase(texto) {
  const s = new Segmentador({ turnId: 0, primeraMinPalabras: 3, primeraCorteComa: 5, maxPalabras: 14 });
  const out = [...s.push(texto), ...s.fin()].map((f) => f.texto);
  return out.length ? out : [texto];
}

export class Orquestador {
  /**
   * @param {object} [o]
   * @param {'auto'|'local'|'remoto'} [o.origenModelos] 'local' = espejo /micropersona/modelos/, 'remoto' = Hugging Face (revisión fijada)
   * @param {boolean} [o.pcDebil] por defecto: ≤ 4 núcleos o ≤ 4 GB
   * @param {boolean} [o.muletillas] decir una frase corta ya sintetizada si el modelo tarda
   * @param {number} [o.maxTokens]
   * @param {number} [o.fps]
   */
  constructor({ origenModelos = 'auto', pcDebil, muletillas = true, maxTokens, temperatura, fps = 30, llm = {}, tts = {}, escucha = {}, ficha = true, guion = true } = {}) {
    this.bus = new EventBus();
    const nucleos = globalThis.navigator?.hardwareConcurrency || 4;
    const memoria = globalThis.navigator?.deviceMemory || 8;
    this.pcDebil = pcDebil ?? (nucleos <= 4 || memoria <= 4);
    // Con ≤ 4 GB, el reconocimiento usa sesiones que gastan menos memoria: −158 MB de huella medidos en la
    // entrevista por voz (1321 → 1163 MB) a cambio de ~+20 % de latencia en la transcripción final.
    this.memoriaBaja = memoria <= 4;
    this.opciones = { origenModelos, muletillas, maxTokens, temperatura, fps, llm, tts, escucha, ficha, guion };
    this.maquina = new MaquinaEstados({ onCambio: (d) => this._cambioEstado(d) });
    this.recursos = new GestorRecursos();
    this.recursos.addEventListener('progreso', (e) => this.bus.emit('progress', e.detail));
    this.reposo = new ProgramadorReposo({ enReposo: () => this.enReposo });
    this.mixer = null; this.renderer = null; this.reloj = null; this.tts = null; this.escucha = null;
    this.resolver = new ResolverProveedor({ crearLocal: () => this._crearLocal() });
    this.resolver.addEventListener('cambio', (e) => this.bus.emit('provider:changed', e.detail));
    this.resolver.addEventListener('aviso', (e) => this.bus.emit('notice', { tipo: 'proveedor', mensaje: e.detail.mensaje }));
    this.turno = null; this.seqTurno = 0;
    this.colaTts = []; this._ttsCorriendo = false;
    this.metricas = { turnos: [], av: [], interrupciones: [] };
    this._raf = null; this._ultimoFrame = 0; this._latRender = 20;
    this.entrevista = null;
    this.liberado = false;
  }

  get estado() { return this.maquina.estado; }
  get indicador() { return DEF_ESTADOS[this.maquina.estado].indicador; }
  get enReposo() { const c = this.maquina.conv, a = this.maquina.audio; return !a.reproduciendo && !a.turnoAbierto && !c.generando && !c.usuarioHablando && !c.transcribiendo; }

  // ——— personaje y recursos ———

  /**
   * ¿Hay espejo propio de modelos? Lo dice micro-persona/modelos.json ({"espejo": true|false}), publicado con la app
   * (en producción false hasta que se suban los modelos a /micropersona/modelos/; servir.mjs responde true si existe
   * trabajo/modelos). Así no se sondean URLs que dan 404 (los dos 404 de la consola en producción eran esos sondeos).
   */
  async _espejo() {
    if (this._espejoP) return this._espejoP;
    this._espejoP = fetch(new URL('../modelos.json', import.meta.url), { cache: 'no-cache' })
      .then((r) => (r.ok ? r.json() : null)).then((j) => (j && typeof j.espejo === 'boolean' ? j.espejo : null)).catch(() => null);
    return this._espejoP;
  }

  async _urlModelo(local, remoto) {
    const o = this.opciones.origenModelos;
    if (o === 'local') return local;
    if (o === 'remoto') return remoto;
    const e = await this._espejo();
    if (e === true) return local;
    if (e === false) return remoto;
    return (await existe(local)) ? local : remoto; // remoto null = «no hay espejo local»
  }

  _crearLocal() {
    const cfg = recommendedConfig({ weakPc: this.pcDebil });
    return new LocalLlmProvider({ ...cfg, ...this.opciones.llm, modelUrl: this._urlLlm || this.opciones.llm.modelUrl || MODELO_POR_DEFECTO.url });
  }

  /**
   * Carga un personaje: identidad, retrato y geometría. Prepara el mezclador y registra los recursos.
   * @param {{identidad:object, retrato:Blob, geometria:object, tablaBoca?:object}} p
   */
  async cargarPersonaje({ identidad, retrato, geometria, tablaBoca }) {
    this.identidad = identidad;
    this.retrato = retrato; this.geometria = geometria;
    this.mixer = new MezcladorMovimiento({ seed: identidad.motion?.seed ?? 1, intensidad: identidad.motion?.intensity ?? 0.8, ...(tablaBoca ? { tablaBoca } : {}) });
    this.recursos.registrar('rostro', 'Rostro animado', async (onProgress) => {
      onProgress({ fase: 'carga' });
      if (this.renderer && !this._rostroListo) { await this.renderer.cargar({ imagen: this.retrato, geometria: this.geometria }); this._rostroListo = true; }
    });
    this.recursos.registrar('voz', 'Voz', async (onProgress, signal) => {
      if (!this.tts) {
        const local = await this._urlModelo(KOKORO.baseLocal + 'tokenizer.json', null);
        // Q8 da la primera frase ~1,1 s antes (4 hilos: 2,2 s frente a 3,3 s) pero gasta ~180 MB más: en equipos de
        // ≤ 4 GB va la W4 (42,7 MiB). Medido en benchmarks/resultados/kokoro-bench-*.json.
        let cuant = this.opciones.tts.cuant || (this.memoriaBaja ? 'w4' : VOZ_CUANT_DEFECTO);
        if (!local && KOKORO.variantes[cuant].soloEspejo) cuant = 'q8'; // la W4 solo está en el espejo propio
        this.tts = new KokoroEngine({ cuant, voz: this.identidad.voice.voiceId, base: local ? KOKORO.baseLocal : KOKORO.baseRemota, threads: this.pcDebil ? 1 : Math.min(4, Math.max(2, Math.floor((navigator.hardwareConcurrency || 4) / 3))), idleMs: 30 * 60 * 1000 });
      }
      await this.tts.load({ onProgress, signal });
    });
    this.recursos.registrar('lenguaje', 'Modelo de lenguaje', async (onProgress, signal) => {
      this._urlLlm = this.opciones.llm.modelUrl || (await this._urlModelo(MODELO_POR_DEFECTO.local, MODELO_POR_DEFECTO.url));
      const l = this.resolver.local;
      if (l && !l.loaded && l.modelUrl !== new URL(this._urlLlm, location.href).href) this.resolver.local = null; // creado antes de saber la URL
      const r = await this.resolver.resolver({ signal });
      if (r.motivo) this.bus.emit('notice', { tipo: 'proveedor', mensaje: r.motivo });
      if (r.proveedor.id !== 'local') { onProgress({ fase: 'preparando' }); await r.proveedor.prepare?.({ signal }).catch((e) => this.bus.emit('notice', { tipo: 'proveedor', mensaje: `La IA externa no respondió al prepararse: ${e.message}` })); }
      if (r.proveedor.id === 'local') {
        await r.proveedor.load({ onProgress, signal });
        // deja leído el prompt de sistema: la primera respuesta no lo procesa desde cero
        onProgress({ fase: 'preparando' });
        await r.proveedor.prepare?.({ messages: [{ role: 'system', content: promptSistema(this.identidad, { ...(this.entrevista || {}), maxFrases: this._maxFrases() }) }], signal }).catch(() => {});
      }
    });
    this.recursos.registrar('escucha', 'Reconocimiento de voz', async (onProgress, signal) => {
      await this._crearEscucha();
      await this.escucha.cargar({ onProgress, signal });
    }, { opcional: true });
    this.bus.emit('character:loaded', { id: identidad.id, nombre: nombreCompleto(identidad) });
  }

  /** Monta el retrato animado en un lienzo y arranca el bucle de animación. */
  async montar(canvas, { size = 512 } = {}) {
    const { RetratoRenderer } = await import('../animation/render-retrato.js');
    this.renderer?.liberar();
    this.renderer = new RetratoRenderer({ canvas, size });
    this._rostroListo = false;
    if (this.retrato) { await this.renderer.cargar({ imagen: this.retrato, geometria: this.geometria }); this._rostroListo = true; }
    this._arrancarBucle();
  }

  /** Prepara voz y modelo de lenguaje en secuencia (progreso real en 'progress'). */
  async preparar({ signal } = {}) {
    this.maquina.aplicar('carga:inicio', {}, ahora());
    try {
      await this.recursos.cargarTodo({ signal });
      if (!this.reloj) this._crearReloj();
      this.maquina.aplicar('carga:lista', {}, ahora());
      if (this.opciones.muletillas && this.tts) this.reposo.encolar('muletillas', (s) => this.tts.prewarm(MULETILLAS, { speed: this.identidad.voice.speed, signal: s }));
      // Respuestas fijas probables (identidad y ficha): Kokoro tarda ~1 s de CPU por segundo de audio en un PC
      // normal y varios en uno lento; precalculadas en reposo, la respuesta por reglas suena al instante.
      if (this.tts) this.reposo.encolar('respuestas-fijas', (s) => this.tts.prewarm(this._frasesFijas(), { speed: this.identidad.voice.speed, signal: s }));
      this.bus.emit('ready', { proveedor: this.resolver.etiqueta });
    } catch (e) {
      if (!signal?.aborted) { this.maquina.aplicar('error', {}, ahora()); this.bus.emit('error', { mensaje: e.message, origen: 'preparar' }); }
      throw e;
    }
  }

  /** Frases que las rutas por reglas dirán con más probabilidad, ya partidas como se van a sintetizar. */
  _frasesFijas() {
    const i = this.identidad, nom = [i.name, i.surname].filter(Boolean).join(' ');
    const base = [`Me llamo ${nom}.`, `Sí, me llamo ${nom}.`, `No, me llamo ${nom}.`, 'Soy un personaje sintético, creado con inteligencia artificial.', 'Todavía no me has dicho tu nombre. ¿Cómo te llamas?', NO_TENGO, ...(i.facts || []).map((f) => f.text)];
    return base.flatMap((t) => partirFrase(t));
  }

  /** Tope de frases por respuesta según la extensión elegida para el personaje (2 a 4). */
  _maxFrases() { return 2 + Math.round((this.identidad?.personality?.verbosity ?? 0.4) * 2); }

  /** Crea y reanuda el AudioContext. Llamar dentro de un gesto del usuario (clic) para que el navegador lo permita. */
  desbloquearAudio() {
    if (!this.reloj) this._crearReloj();
    return this.reloj.reanudar();
  }

  _crearReloj() {
    this.reloj = new RelojAudio({ volumen: this._volumen ?? 0.9 });
    this.reloj.addEventListener('inicio', (e) => this._segmentoInicio(e.detail.segmento));
    this.reloj.addEventListener('fin', (e) => { if (!e.detail.cancelado) this.maquina.aplicar('audio:fin', {}, ahora()); });
    this.reloj.addEventListener('vacio', () => this._quizaFinTurno());
    this.reloj.addEventListener('subcarga', (e) => this.bus.emit('audio:underrun', e.detail));
  }

  // ——— entrevista ———

  /**
   * @param {{modo?:string, tema?:string, rol?:string, dificultad?:string, entrada?:string[], saludo?:boolean, sesionId?:string}} [o]
   */
  async iniciarEntrevista({ modo, tema, rol, dificultad, entrada = ['texto'], saludo = true, sesionId } = {}) {
    if (!this.identidad) throw new Error('Primero carga un personaje.');
    const iv = this.identidad.interview || {};
    this.entrevista = { modo: modo || iv.mode || 'libre', tema: tema ?? iv.topic ?? '', rol: rol || iv.role || 'entrevistado', dificultad: dificultad || iv.difficulty, inicio: Date.now() };
    // examen y entrevista laboral con lista de preguntas: el guion lo lleva el orquestador (el saludo ya hace la 1.ª)
    this.entrevista.guion = this.opciones.guion && conGuion(this.identidad, this.entrevista.modo);
    this.entrevista.pregunta = this.entrevista.guion ? 1 : 0;
    this.memoria = new MemoriaSesion({ sesionId: sesionId || `s-${Date.now().toString(36)}`, personaId: this.identidad.id });
    this.usuario = new MemoriaUsuario(); // lo que la persona dice de sí misma, separado de la identidad del personaje
    this.dichas = [];                     // frases ya dichas por el personaje (guardia de repetición)
    await this.reloj?.reanudar();
    if (entrada.includes('microfono')) await this.activarMicrofono();
    if (saludo) {
      const s = saludoInicial(this.identidad, { modo: this.entrevista.modo });
      await this._decirFijo(s, { origen: 'saludo' });
    }
    this.bus.emit('interview:started', { ...this.entrevista, sesionId: this.memoria.sesionId });
  }

  /** La persona escribe (para el estado «Leyendo»). */
  escribiendo() { this.maquina.aplicar('texto:escribiendo', {}, ahora()); }

  /** Envía un mensaje de texto (o una transcripción final). */
  async enviar(texto, { origen = 'texto' } = {}) {
    const m = moderarEntrada(texto);
    if (!m.texto) return null;
    if (this.turno) this.interrumpir('nuevo-mensaje');
    this.reposo.ceder();
    const turnId = ++this.seqTurno;
    const ctl = new AbortController();
    const llm = new AbortController(); // corta solo la generación (tope de frases), no la voz ya en cola
    const maxFrases = this._maxFrases();
    const T = { id: turnId, ctl, llm, t0: ahora(), origen, dicho: [], frases: 0, maxFrases, cerrado: false, metricas: { origen }, seg: new Segmentador({ turnId, primeraMinPalabras: 3, primeraCorteComa: 5 }) }; // primera cláusula corta: Kokoro tarda ~1 s de CPU por segundo de audio
    this.turno = T;
    this.maquina.aplicar('mensaje:recibido', {}, ahora());
    this.bus.emit('message:user', { turnId, texto: m.texto, origen, motivos: m.motivos });
    const ventana = this.memoria.ventana();
    const resumen = this.memoria.resumen();
    this.memoria.agregar('user', m.texto, { origen });
    if (m.categoria === 'autolesion') { await this._decirFijo(RESPUESTA_AUTOLESION, { origen: 'seguridad', turnId }); return turnId; }

    T.permitidos = permitidosDe(this.identidad, m.texto);
    T.respuestaPersona = m.texto;
    // Ficha de datos: una pregunta biográfica se contesta con la ficha (o «No tengo ese dato»), sin el modelo.
    const g = this.entrevista.guion;
    const nuevo = this.usuario.actualizar(m.texto);
    // Análisis de sentimiento de lo que dijo la persona: el rostro se alegra, se preocupa o se sorprende ya mientras piensa
    T.emocion = sentimientoUsuario(m.texto);
    if (T.emocion) this._emocionar(T.emocion);
    if (this.opciones.ficha && !g) {
      // Identidad (quién es quién) por reglas, sin el modelo
      const ruta = enrutarDialogo(m.texto, { identidad: this.identidad, usuario: this.usuario, nuevo });
      if (ruta) {
        T.metricas.ruta = ruta.tipo;
        this.maquina.aplicar('llm:inicio', {}, ahora());
        for (const parte of partirFrase(ruta.frase)) this._frase(T, { idx: T.seg.idx++, texto: parte }, { forzar: true });
        if (!ruta.sigue) { T.generado = true; this.maquina.aplicar('llm:fin', {}, ahora()); return turnId; }
        this.maquina.aplicar('llm:fin', {}, ahora());
      }
    }
    if (this.opciones.ficha && !g && !T.metricas.ruta) {
      const f = responderDesdeFicha(this.identidad, m.texto);
      if (f) {
        T.metricas.ficha = f.enFicha ? 'dato' : 'sin-dato';
        this.maquina.aplicar('llm:inicio', {}, ahora());
        for (const parte of partirFrase(f.frase)) this._frase(T, { idx: T.seg.idx++, texto: parte }, { forzar: true });
        T.generado = true; this.maquina.aplicar('llm:fin', {}, ahora());
        return turnId;
      }
    }
    if (g) T.maxFrases = 1;
    const mensajes = construirMensajes(this.identidad, ventana, m.texto, { ...this.entrevista, resumen, maxFrases: T.maxFrases, soloComentar: g, usuario: this.usuario.paraPrompt(), ficha: this.opciones.ficha, reaccionesEtiqueta: !this.resolver.esLocal });
    this.maquina.aplicar('llm:inicio', {}, ahora());
    this._programarMuletilla(T);
    this._generar(T, mensajes).catch((e) => {
      if (T.ctl.signal.aborted) return;
      this.maquina.aplicar('llm:error', {}, ahora());
      this.bus.emit('error', { origen: 'conversacion', mensaje: e.message });
      this._cerrarTurno(T);
    });
    return turnId;
  }

  async _generar(T, mensajes) {
    let acumulado = '', etiquetaResuelta = this.resolver.esLocal;
    let stats = null;
    const temperatura = this.opciones.temperatura ?? (this.resolver.esLocal ? 0.2 : 0.6);
    const maxTokens = this.opciones.maxTokens ?? (this.resolver.esLocal ? 120 : 220);
    const signal = AbortSignal.any([T.ctl.signal, T.llm.signal]);
    for await (const ev of this.resolver.stream({ messages: mensajes, maxTokens, temperature: temperatura, signal, turnId: T.id }, { onCargaLocal: (p) => this.bus.emit('progress', [{ id: 'lenguaje', nombre: 'Modelo de lenguaje', estado: 'cargando', ...p }]) })) {
      if (T.ctl.signal.aborted || this.turno !== T) return;
      if (ev.type === 'token') {
        if (T.metricas.primerTokenMs == null) { T.metricas.primerTokenMs = ahora() - T.t0; this.maquina.aplicar('llm:token', {}, ahora()); }
        this.bus.emit('response:token', { turnId: T.id, text: ev.text });
        let texto = ev.text;
        if (!etiquetaResuelta) {
          acumulado += texto;
          const r = extraerEtiqueta(acumulado);
          if (r.pendiente) continue;
          etiquetaResuelta = true; texto = r.resto;
          if (r.reaccion) this._reaccionar(r.reaccion);
        }
        for (const f of T.seg.push(texto)) this._frase(T, f);
      } else if (ev.type === 'done') { stats = ev.stats; }
      else if (ev.type === 'corte') { break; }
    }
    if (T.ctl.signal.aborted || this.turno !== T) return;
    if (!etiquetaResuelta && acumulado) for (const f of T.seg.push(extraerEtiqueta(acumulado).resto)) this._frase(T, f);
    // si la generación se cortó (tope de frases o de tokens), el resto es una frase a medias: no se dice
    const truncado = T.llm.signal.aborted || stats?.finishReason === 'length';
    for (const f of T.seg.fin()) if (!truncado || /[.!?…»")\]]$/.test(f.texto)) this._frase(T, f);
    T.metricas.truncado = truncado;
    if (this.entrevista?.guion) { // guion: después del comentario, la siguiente pregunta de la lista (o el cierre)
      const qs = this.identidad.interview.openingQuestions, k = this.entrevista.pregunta;
      const texto = k < qs.length ? `Siguiente pregunta: ${qs[k]}` : this.entrevista.modo === 'examen' ? 'Eso es todo. Gracias por tus respuestas; pulsa Finalizar para ver la evaluación.' : 'Hemos terminado. Gracias por tu tiempo.';
      this.entrevista.pregunta = k + 1;
      this._frase(T, { idx: T.seg.idx++, texto }, { forzar: true });
      T.metricas.guion = { pregunta: k, siguiente: k < qs.length };
    }
    T.metricas.llm = stats; T.metricas.proveedor = this.resolver.etiqueta;
    T.generado = true;
    this.maquina.aplicar('llm:fin', {}, ahora());
    if (!T.frases) await this._decirFijo('¿Me lo puedes preguntar de otra forma?', { origen: 'vacio', turnId: T.id });
    this._quizaFinTurno();
  }

  _frase(T, f, { forzar = false } = {}) {
    if (T.frases >= T.maxFrases && !forzar) return;
    const mod = moderarSalida(f.texto);
    if (!mod.texto) return;
    if (!forzar && T.permitidos && this.opciones.ficha) { // guardia: ningún dato personal que no esté en la ficha
      const v = verificarFrase(mod.texto, T.permitidos);
      if (!v.ok) {
        this.bus.emit('safety:blocked', { turnId: T.id, motivo: v.motivo, original: mod.texto });
        T.metricas.datosBloqueados = (T.metricas.datosBloqueados || 0) + 1;
        if (T.yaNoTengo || this.entrevista?.guion) return; // en un examen no se dice «No tengo ese dato»: se omite
        T.yaNoTengo = true; mod.texto = NO_TENGO;
      }
    }
    if (!forzar && this.entrevista?.guion && T.respuestaPersona && (repite(mod.texto, T.respuestaPersona) || (mod.texto.match(/\S+/g) || []).length > 12)) {
      // en el guion el comentario es breve y no repite ni explica la respuesta (medido: el modelo de 350M la reformulaba)
      T.metricas.repeticionEvitada = mod.texto; mod.texto = ['Gracias.', 'Entendido.', 'Tomo nota.'][this.entrevista.pregunta % 3];
    } else if (!forzar && this.opciones.ficha) { // ni repetir frases ya dichas ni hacer eco de lo que dijo la persona
      const rep = esRepeticion(mod.texto, { previas: (this.dichas || []).slice(-8), ultimoMensaje: T.respuestaPersona }) || (seApropia(mod.texto, this.usuario) && 'apropia-datos-de-la-persona');
      if (rep) { this.bus.emit('safety:blocked', { turnId: T.id, motivo: `repeticion:${rep}`, original: mod.texto }); T.metricas.repeticiones = (T.metricas.repeticiones || 0) + 1; return; }
    }
    this.dichas?.push(mod.texto); if (this.dichas?.length > 40) this.dichas.shift();
    if (mod.bloqueada) this.bus.emit('safety:blocked', { turnId: T.id, motivo: mod.motivo });
    if (T.frases === 0) {
      T.metricas.primeraFraseMs = ahora() - T.t0;
      if (this.resolver.esLocal) { const r = reaccionHeuristica(mod.texto); if (r) this._reaccionar(r); }
      const sr = sentimientoRespuesta(mod.texto); // la respuesta confirma la emoción (o la pone si la persona no expresó ninguna)
      if (sr && (!T.emocion || T.emocion.emocion === 'interes')) { T.emocion = sr; this._emocionar(sr); }
    }
    if (T.emocion) this.mixer?.prolongarEmocion(ahora() + 6000); // se sostiene mientras siga hablando
    T.frases++;
    this.bus.emit('response:sentence', { turnId: T.id, idx: f.idx, texto: mod.texto });
    this.colaTts.push({ turnId: T.id, idx: f.idx, texto: mod.texto });
    this._bombearTts();
    if (!forzar && ((mod.bloqueada && mod.motivo !== 'datos de contacto ocultados') || T.frases >= T.maxFrases)) T.llm?.abort(); // respuestas breves: no se sigue generando
  }

  _emocionar(e) {
    this.mixer?.setEmocion(e.emocion, e.intensidad, ahora(), 9000);
    this.bus.emit('emotion', e);
  }

  _reaccionar(r) {
    if (r.estado) this.maquina.aplicar('reaccion', { estado: r.estado, intensidad: r.intensidad }, ahora());
    if (r.gesto) this.mixer?.gesto(r.gesto, ahora(), r.intensidad / 0.4);
    this.bus.emit('reaction', r);
  }

  /** Muletilla: si el modelo tarda en dar la primera frase, el personaje dice una frase corta ya sintetizada. */
  _programarMuletilla(T) {
    if (!this.opciones.muletillas || !this.tts) return;
    const espera = this.pcDebil ? 1500 : 1200;
    T.tMuletilla = setTimeout(() => {
      if (this.turno !== T || T.frases > 0 || T.ctl.signal.aborted) return;
      const frase = MULETILLAS[(T.id * 7) % 3];
      const r = this.tts.getCached(frase);
      if (!r) return;
      T.muletilla = frase;
      this.reloj.encolar({ ...r, turnId: T.id, idx: -1, texto: frase });
    }, espera);
  }

  /** Bucle de síntesis: una frase a la vez, con contrapresión (no sintetiza más de ~6 s por delante). */
  async _bombearTts() {
    if (this._ttsCorriendo) return;
    this._ttsCorriendo = true;
    try {
      while (this.colaTts.length) {
        const it = this.colaTts[0];
        const T = this.turno;
        if (!T || it.turnId !== T.id || T.ctl.signal.aborted) { this.colaTts.shift(); continue; }
        if (this.reloj.colchon() > 6) { await new Promise((r) => setTimeout(r, 120)); continue; }
        this.colaTts.shift();
        const t0 = ahora();
        let r;
        // frases fijas ya sintetizadas en reposo (nombre, ficha, «No tengo ese dato»…): salen al instante
        try { r = this.tts.getCached?.(it.texto) || await this.tts.synthesize(it.texto, { speed: this.identidad.voice.speed, signal: T.ctl.signal }); }
        catch (e) { if (T.ctl.signal.aborted) continue; this.bus.emit('error', { origen: 'voz', mensaje: e.message }); continue; }
        if (this.turno !== T || T.ctl.signal.aborted) continue;
        if (it.idx === 0 || T.metricas.primerAudioListoMs == null) { T.metricas.primerAudioListoMs = ahora() - T.t0; T.metricas.sintesisPrimeraMs = ahora() - t0; T.metricas.timing = r.timing; }
        clearTimeout(T.tMuletilla);
        this.reloj.encolar({ ...r, turnId: T.id, idx: it.idx, texto: it.texto });
      }
    } finally { this._ttsCorriendo = false; }
  }

  _segmentoInicio(s) {
    this.maquina.aplicar('audio:inicio', {}, ahora());
    const T = this.turno;
    if (T && s.turnId === T.id) {
      if (T.metricas.primerAudibleMs == null) { T.metricas.primerAudibleMs = ahora() - T.t0; this.bus.emit('speech:start', { turnId: T.id }); }
      if (s.idx >= 0 && T.metricas.primerAudibleRespuestaMs == null) T.metricas.primerAudibleRespuestaMs = ahora() - T.t0; // sin contar la muletilla
      if (s.idx < 0) T.metricas.muletilla = s.texto;
      if (s.idx >= 0) T.dicho.push(s.texto);
    }
    this.escucha?.setAvatarHablando(true);
    this.escucha?.marcarTextoAvatar?.(s.texto);
    this.bus.emit('subtitle', { turnId: s.turnId, idx: s.idx, texto: s.texto, palabras: s.words, inicioPerf: ahora(), duracion: s.duracion });
  }

  _quizaFinTurno() {
    const T = this.turno;
    if (!T || T.cerrado) return;
    const pendientes = this.colaTts.some((x) => x.turnId === T.id) || this._ttsCorriendo;
    const sonando = this.reloj?.segmentos.some((s) => s.turnId === T.id && !s.finEmitido);
    if (T.generado && !pendientes && !sonando) this._cerrarTurno(T);
  }

  _cerrarTurno(T, { interrumpido = false } = {}) {
    if (T.cerrado) return;
    T.cerrado = true; clearTimeout(T.tMuletilla);
    this.maquina.aplicar('turno:fin', {}, ahora());
    this.escucha?.setAvatarHablando(false);
    const texto = T.dicho.join(' ');
    if (texto) this.memoria?.agregar('assistant', texto, interrumpido ? { interrumpido: true } : {});
    T.metricas.totalMs = ahora() - T.t0; T.metricas.interrumpido = interrumpido; T.metricas.frases = T.frases;
    this.metricas.turnos.push({ turnId: T.id, ...T.metricas });
    this.bus.emit('speech:end', { turnId: T.id, interrumpido });
    this.bus.emit('turn:metrics', { turnId: T.id, ...T.metricas });
    if (this.turno === T) this.turno = null;
  }

  /** Frase fija (saludo, respuesta de seguridad): sin modelo de lenguaje, solo voz. */
  async _decirFijo(texto, { origen, turnId } = {}) {
    const T = turnId && this.turno?.id === turnId ? this.turno : { id: ++this.seqTurno, ctl: new AbortController(), llm: new AbortController(), t0: ahora(), dicho: [], frases: 0, maxFrases: 1, metricas: { origen } };
    this.turno = T; T.generado = true;
    this.bus.emit('response:sentence', { turnId: T.id, idx: 0, texto });
    if (!this.tts?.loaded) { this.memoria?.agregar('assistant', texto, { origen }); this.bus.emit('subtitle', { turnId: T.id, idx: 0, texto, palabras: [], sinVoz: true }); this.turno = null; return; }
    this.maquina.aplicar('llm:inicio', {}, ahora()); this.maquina.aplicar('llm:fin', {}, ahora());
    T.frases = 1;
    this.colaTts.push({ turnId: T.id, idx: 0, texto });
    await this._bombearTts();
  }

  /** Corta la respuesta en curso: LLM, síntesis pendiente, cola de audio y boca. */
  interrumpir(motivo = 'boton') {
    const T = this.turno;
    if (!T) return null;
    const t0 = ahora();
    T.ctl.abort();
    clearTimeout(T.tMuletilla);
    this.colaTts = this.colaTts.filter((x) => x.turnId !== T.id);
    const msAudio = this.reloj?.cancelar() ?? 0;
    this.mixer?.setHabla(null);
    this.maquina.aplicar('interrupcion', {}, ahora());
    this._cerrarTurno(T, { interrumpido: true });
    const latenciaMs = ahora() - t0;
    this.metricas.interrupciones.push({ motivo, latenciaMs, msAudio });
    this.bus.emit('interrupted', { turnId: T.id, motivo, latenciaMs });
    setTimeout(() => this.maquina.aplicar('interrupcion:completa', {}, ahora()), 460);
    return latenciaMs;
  }

  // ——— micrófono ———

  async _crearEscucha() {
    if (this.escucha) return;
    const { Escucha } = await import('../speech/escucha.js');
    const hilos = this.pcDebil ? 1 : 2;
    const ahorro = this.memoriaBaja ? { ahorroMemoria: true, opcionesSesion: { enableCpuMemArena: false, enableMemPattern: false, extra: { session: { disable_prepacking: '1' } } } } : {};
    const esp = this.opciones.origenModelos === 'local' ? true : this.opciones.origenModelos === 'remoto' ? false : await this._espejo();
    if (esp !== null) ahorro.origen = esp ? 'local' : 'remoto'; // sin sondeos que den 404
    this.escucha = new Escucha({ modo: 'continuo', ...this.opciones.escucha, stt: { hilos, ...ahorro, ...(this.opciones.escucha.stt || {}) } });
    const e = this.escucha;
    const on = (t, fn) => e.addEventListener(t, (ev) => fn(ev.detail));
    on('estado', (d) => { this.maquina.aplicar(d.activo ? 'mic:activo' : 'mic:inactivo', {}, ahora()); this.bus.emit('microphone:state', d); });
    on('nivel', (d) => this.bus.emit('microphone:level', d));
    on('voz-inicio', (d) => {
      this.reposo.ceder();
      if (d.duranteAvatar) { if (this.reloj) { this._volPrevio = this.reloj.volumen; this.reloj.volumen = this._volPrevio * 0.5; } }
      else this.maquina.aplicar('vad:inicio', {}, ahora());
      this.bus.emit('vad:start', d);
    });
    on('voz-fin', (d) => { this.maquina.aplicar('vad:fin', { transcribe: true }, ahora()); this.bus.emit('vad:end', d); });
    on('parcial', (d) => { if (!d.eco) { this.maquina.aplicar('stt:parcial', { nuevo: true }, ahora()); this.bus.emit('transcript:partial', d); } });
    on('interrupcion', (d) => { this.interrumpir('voz'); this.bus.emit('barge-in', d); });
    on('final', (d) => {
      this.maquina.aplicar('stt:final', {}, ahora());
      this._restaurarVolumen();
      this.bus.emit('transcript:final', d);
      if (d.texto) this.enviar(d.texto, { origen: 'voz' });
    });
    on('descartado', (d) => { this.maquina.aplicar('stt:descartado', {}, ahora()); this._restaurarVolumen(); this.bus.emit('transcript:discarded', d); });
    on('aviso', (d) => this.bus.emit('notice', { tipo: 'eco', mensaje: d.mensaje, sugerencia: d.sugerencia }));
    on('error', (d) => this.bus.emit('error', { origen: 'microfono', mensaje: d.mensaje }));
  }

  _restaurarVolumen() { if (this._volPrevio != null && this.reloj) { this.reloj.volumen = this._volPrevio; this._volPrevio = null; } }

  /** Pide el micrófono (desde un gesto del usuario), carga VAD + reconocimiento si hace falta y empieza a escuchar. */
  async activarMicrofono({ signal } = {}) {
    await this.recursos.cargar('escucha', { signal });
    await this.escucha.iniciar();
    if (this.maquina.audio.reproduciendo) this.escucha.setAvatarHablando(true);
  }

  desactivarMicrofono() { this.escucha?.detener(); }
  pulsarParaHablar(activo) { this.escucha?.pulsar(activo); }
  semiduplex(activo) { this.escucha?.setSemiduplex(activo); }

  set volumen(v) { this._volumen = v; if (this.reloj) this.reloj.volumen = v; }
  get volumen() { return this.reloj?.volumen ?? this._volumen ?? 0.9; }

  // ——— animación ———

  _cambioEstado(d) {
    this.mixer?.setPerfil(d.a, d.t);
    this.bus.emit('state:changed', { de: d.de, a: d.a, indicador: DEF_ESTADOS[d.a].indicador, evento: d.evento, tecnico: d.tecnico });
  }

  _arrancarBucle() {
    if (this._raf != null) return;
    const paso = () => {
      this._raf = requestAnimationFrame(paso);
      const t = ahora();
      if (t - this._ultimoFrame < 1000 / this.opciones.fps - 2) return;
      this._ultimoFrame = t;
      this.reloj?.tick(t);
      this.maquina.tick(t);
      if (!this.mixer || !this.renderer) return;
      // la boca lee la posición REAL del audio, adelantada la latencia medida del render
      const pos = this.reloj ? this.reloj.posicion(t + this._latRender) : null;
      this.mixer.setHabla(pos?.sonando ? { visemas: pos.segmento.visemes, t: pos.t, palabras: pos.segmento.words } : null);
      const pose = this.mixer.paso(t);
      const id = this.renderer.render(pose);
      if (pos?.sonando) {
        const seg = pos.segmento, tUsado = pos.t;
        this.renderer.esperar(id).then((m) => {
          if (!m || m.id !== id) return;
          const tf = ahora();
          this._latRender = this._latRender * 0.9 + (tf - t) * 0.1;
          const real = this.reloj.posicion(tf);
          if (real.segmento === seg) { this.metricas.av.push(Math.round((tUsado - real.t) * 1000)); if (this.metricas.av.length > 5000) this.metricas.av.shift(); }
        });
      }
    };
    this._raf = requestAnimationFrame(paso);
  }

  /** Resumen de las medidas de la sesión (para el SDK, los benchmarks y la interfaz). */
  medidas() {
    const av = this.metricas.av;
    const turnos = this.metricas.turnos.filter((x) => x.primerAudibleMs != null && x.origen !== 'saludo');
    return {
      avOffsetMs: { n: av.length, p50: q(av, 0.5), p95: q(av.map(Math.abs), 0.95), media: av.length ? Math.round(av.reduce((a, b) => a + b, 0) / av.length) : null, nota: 'positivo = la boca va por delante del audio según el reloj de salida del AudioContext' },
      render: this.renderer?.stats || null,
      latenciaRenderMs: Math.round(this._latRender),
      primerAudibleMs: { p50: q(turnos.map((x) => x.primerAudibleMs), 0.5), lista: turnos.map((x) => Math.round(x.primerAudibleMs)) },
      primerTokenMs: { p50: q(turnos.map((x) => x.primerTokenMs).filter((x) => x != null), 0.5) },
      interrupciones: this.metricas.interrupciones,
      subcargas: this.reloj?.subcargas ?? 0,
      derivaMaxMs: this.reloj ? Math.round(this.reloj.derivaMaxMs) : null,
      transiciones: this.maquina.historial.length,
      violaciones: this.maquina.violaciones,
      proveedor: this.resolver.etiqueta,
    };
  }

  // ——— fin ———

  /** Termina la entrevista: corta lo pendiente, cierra el micrófono y guarda el historial. */
  async finalizar() {
    this.interrumpir('fin');
    this.desactivarMicrofono();
    this.maquina.aplicar('sesion:fin', {}, ahora());
    await this.memoria?.guardar().catch(() => {});
    this.bus.emit('interview:ended', { sesionId: this.memoria?.sesionId, medidas: this.medidas() });
  }

  /** Libera modelos, workers, micrófono, audio y animación. */
  async liberar() {
    this.liberado = true;
    if (this._raf != null) cancelAnimationFrame(this._raf); this._raf = null;
    this.turno?.ctl.abort();
    this.escucha?.detener(); this.escucha?.liberar?.(); this.escucha = null;
    this.renderer?.liberar(); this.renderer = null;
    this.tts?.dispose(); this.tts = null;
    await this.resolver.local?.unload?.().catch(() => {});
    await this.reloj?.cerrar(); this.reloj = null;
    this.bus.emit('disposed', {});
    this.bus.limpiar();
  }
}
