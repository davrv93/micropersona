// Proveedor de lenguaje local: un modelo pequeño corre dentro del navegador (llama.cpp en WASM vía wllama 4.0.0).
// Sin claves, sin servidor: el modelo se descarga una vez (de Hugging Face, revisión fijada) y queda en la caché OPFS.
//
//   import { LocalLlmProvider, recommendedConfig, MODELO_POR_DEFECTO } from './local-llm.js';
//   const cfg = recommendedConfig({ hardwareConcurrency: navigator.hardwareConcurrency, deviceMemory: navigator.deviceMemory });
//   const llm = new LocalLlmProvider({ modelUrl: MODELO_POR_DEFECTO.url, ...cfg });
//   await llm.load({ onProgress: (p) => console.log(p) });
//   for await (const ev of llm.stream({ messages, maxTokens: 160, temperature: 0.7, signal, turnId })) { ... }
//   await llm.unload();
//
// La inferencia corre en los workers de wllama (el hilo principal solo recibe trozos de texto).
// Especulación: n-gramas sobre el propio contexto (sin modelo borrador) o un modelo borrador de la misma familia.
// Ver benchmarks/llm-bench.mjs y benchmarks/resultados/llm-*.json para las cifras medidas.

import { Wllama, LoggerWithoutDebug, LogLevel } from '../../vendor/wllama/index.js';

const WASM_URL = new URL('../../vendor/wllama/wllama.wasm', import.meta.url).href;

/**
 * Modelos verificados (tamaño, licencia y revisión fijada en Hugging Face).
 * `url` es la de producción; `local` es el espejo de desarrollo servido por herramientas/servir.mjs.
 * @type {Record<string, {id:string, repo:string, archivo:string, revision:string, bytes:number, sha256:string, licencia:string, licenciaUrl:string, url:string, local:string}>}
 */
export const MODELOS = {
  'lfm2.5-350m-qad-q4_0': {
    id: 'lfm2.5-350m-qad-q4_0',
    repo: 'LiquidAI/LFM2.5-350M-GGUF',
    archivo: 'LFM2.5-350M-QAD-Q4_0.gguf',
    revision: '657e078c94084481950a2d555a941481f715536b',
    bytes: 219312832,
    sha256: '3d10b6ab8fc91a919534b9558e266255aca0bbc7f6d015963599aa9e74e05b1d',
    licencia: 'LFM Open License v1.0 (uso comercial gratuito por debajo de 10 M USD de ingresos anuales)',
    licenciaUrl: 'https://huggingface.co/LiquidAI/LFM2.5-350M-GGUF/blob/657e078c94084481950a2d555a941481f715536b/LICENSE',
    url: 'https://huggingface.co/LiquidAI/LFM2.5-350M-GGUF/resolve/657e078c94084481950a2d555a941481f715536b/LFM2.5-350M-QAD-Q4_0.gguf',
    local: '/micropersona/modelos/llm/LFM2.5-350M-QAD-Q4_0.gguf',
  },
  'lfm2.5-1.2b-qad-q4_0': {
    id: 'lfm2.5-1.2b-qad-q4_0',
    repo: 'LiquidAI/LFM2.5-1.2B-Instruct-GGUF',
    archivo: 'LFM2.5-1.2B-Instruct-QAD-Q4_0.gguf',
    revision: '8ed288026e23958ad9dfa92d53ed773a8eee7125',
    bytes: 695755488,
    sha256: 'bb741ebb106d543e9de114b843a3d3d73d51c74b5801e69da2abde821a0cb3e1',
    licencia: 'LFM Open License v1.0 (uso comercial gratuito por debajo de 10 M USD de ingresos anuales)',
    licenciaUrl: 'https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct-GGUF/blob/8ed288026e23958ad9dfa92d53ed773a8eee7125/LICENSE',
    url: 'https://huggingface.co/LiquidAI/LFM2.5-1.2B-Instruct-GGUF/resolve/8ed288026e23958ad9dfa92d53ed773a8eee7125/LFM2.5-1.2B-Instruct-QAD-Q4_0.gguf',
    local: '/micropersona/modelos/llm/LFM2.5-1.2B-Instruct-QAD-Q4_0.gguf',
  },
  'qwen3-0.6b-q4_k_m': {
    id: 'qwen3-0.6b-q4_k_m',
    repo: 'unsloth/Qwen3-0.6B-GGUF',
    archivo: 'Qwen3-0.6B-Q4_K_M.gguf',
    revision: '50968a4468ef4233ed78cd7c3de230dd1d61a56b',
    bytes: 396705472,
    sha256: 'ac2d97712095a558e31573f62f466a3f9d93990898b0ec79d7c974c1780d524a',
    licencia: 'Apache-2.0',
    licenciaUrl: 'https://huggingface.co/Qwen/Qwen3-0.6B/blob/main/LICENSE',
    url: 'https://huggingface.co/unsloth/Qwen3-0.6B-GGUF/resolve/50968a4468ef4233ed78cd7c3de230dd1d61a56b/Qwen3-0.6B-Q4_K_M.gguf',
    local: '/micropersona/modelos/llm/Qwen3-0.6B-Q4_K_M.gguf',
  },
};

/** Modelo por defecto del producto (elegido por benchmarks/llm-bench.mjs; ver resultados/llm-resumen.json). */
export const MODELO_POR_DEFECTO = MODELOS['lfm2.5-350m-qad-q4_0'];

/**
 * Parámetros de especulación por n-gramas que se pasan a llama.cpp (las configuraciones con más aceptación medida).
 * 'ngram-simple': busca los últimos `size_n` tokens en el contexto y propone los `size_m` que los siguieron.
 * 'ngram-mod': tabla de n-gramas con hash sobre el contexto (n_match tokens de búsqueda, borrador de n_min..n_max).
 * Con los valores internos de llama.cpp (specParams: {}) casi no hay borradores en respuestas cortas.
 * Medido en CPU: misma salida, pero más lento que sin especulación; por eso recommendedConfig la deja en 'off'.
 */
export const PARAMS_ESPECULACION = {
  'ngram-simple': { spec_ngram_simple_size_n: 3, spec_ngram_simple_size_m: 8, spec_ngram_simple_min_hits: 1 },
  'ngram-mod': { spec_ngram_mod_n_match: 3, spec_ngram_mod_n_min: 1, spec_ngram_mod_n_max: 6 },
  draft: { spec_draft_n_max: 8, spec_draft_n_min: 1 },
};

/** Valores de `speculative` aceptados y el `spec_type` de llama.cpp al que corresponden. */
const SPEC_TYPE = { off: null, 'ngram-simple': 'ngram-simple', 'ngram-mod': 'ngram-mod', draft: 'draft-simple' };

/** Muestreo por arquitectura (tarjeta del modelo), salvo la temperatura, que decide quien llama. */
const MUESTREO = {
  lfm2: { top_k: 50, top_p: 1, min_p: 0.05, repeat_penalty: 1.05 },
  qwen3: { top_k: 20, top_p: 0.8, min_p: 0, repeat_penalty: 1.0, presence_penalty: 1.0 },
  _: { top_k: 40, top_p: 0.9, min_p: 0.05, repeat_penalty: 1.05 },
};

const ahora = () => performance.now();

/**
 * @typedef {{fase:'descarga'|'carga'|'calentamiento', loaded:number|null, total:number|null, fromCache:boolean}} ProgresoCarga
 * @typedef {{role:'system'|'user'|'assistant', content:string}} Mensaje
 * @typedef {{ttftMs:number|null, promptTokens:number, cachedTokens:number, promptMs:number|null, tokens:number,
 *   tokPerSec:number|null, decodeMs:number|null, draftN:number, draftAccepted:number, acceptRate:number|null,
 *   speculative:string, aborted:boolean, abortLatencyMs:number|null, finishReason:string|null, totalMs:number, turnId:any}} EstadisticasTurno
 */

export class LocalLlmProvider {
  id = 'local';
  label = 'IA local en tu equipo';

  /**
   * @param {object} o
   * @param {string} [o.modelUrl] URL del GGUF (absoluta o relativa a la página). Por defecto, el modelo del producto en Hugging Face.
   * @param {number} [o.nThreads] Hilos de cálculo; >1 solo si la página está aislada (crossOriginIsolated).
   * @param {number} [o.nCtx] Tamaño del contexto en tokens (define la memoria de la caché KV).
   * @param {'off'|'ngram-simple'|'ngram-mod'|'draft'} [o.speculative]
   * @param {string} [o.draftUrl] GGUF del modelo borrador (misma familia y vocabulario), solo con speculative:'draft'.
   * @param {object} [o.specParams] Sustituye por completo los parámetros de PARAMS_ESPECULACION (claves spec_* de wllama); {} = valores internos de llama.cpp.
   * @param {number} [o.nBatch] Tokens del prompt por paso (64 por defecto). La cancelación durante la lectura del prompt espera
   *   a que termine el paso en curso: medido 0,16 s con 32, 0,3 s con 64, 1,5 s con 256, sin perder velocidad de lectura (llm-lote-*.json).
   * @param {'f16'|'q8_0'} [o.cacheType] Precisión de la caché KV.
   * @param {number} [o.gpuLayers] Capas en WebGPU (0 = solo CPU, por defecto).
   * @param {boolean} [o.warmup] Ejecutar una generación mínima al cargar (fase «calentamiento»).
   * @param {boolean} [o.debug] Registrar los mensajes nativos de llama.cpp en la consola.
   */
  constructor({ modelUrl, nThreads, nCtx, speculative = 'off', draftUrl, specParams, nBatch = 64, cacheType = 'f16', gpuLayers = 0, warmup = true, debug = false } = {}) {
    if (!(speculative in SPEC_TYPE)) throw new Error(`speculative no válido: ${speculative}`);
    if (speculative === 'draft' && !draftUrl) throw new Error('speculative:"draft" necesita draftUrl');
    this.modelUrl = absoluta(modelUrl || MODELO_POR_DEFECTO.url);
    this.draftUrl = speculative === 'draft' ? absoluta(draftUrl) : undefined;
    this.nThreads = Math.max(1, nThreads || recommendedConfig({}).nThreads);
    this.nCtx = nCtx || 2048;
    this.speculative = speculative;
    this.specParams = specParams;
    this.nBatch = nBatch;
    this.cacheType = cacheType;
    this.gpuLayers = gpuLayers;
    this.warmup = warmup;
    this.debug = debug;
    /** @type {Wllama|null} */ this._w = null;
    this._cola = Promise.resolve();
    this._arq = '_';
    this._kwargs = undefined;
    /** Datos de la última carga (tiempos, tamaño, si vino de caché). */
    this.infoCarga = null;
  }

  get loaded() {
    return !!this._w && this._w.isModelLoaded();
  }

  /**
   * Descarga (o lee de la caché OPFS) y carga el modelo. Informa solo bytes reales.
   * @param {{onProgress?:(p:ProgresoCarga)=>void, signal?:AbortSignal}} [o]
   */
  async load({ onProgress, signal } = {}) {
    if (this.loaded) return this.infoCarga;
    signal?.throwIfAborted();
    const progreso = (p) => { try { onProgress?.(p); } catch { /* la UI no debe romper la carga */ } };
    // Los mensajes nativos de llama.cpp solo se emiten al cargar: de ellos salen los tamaños reales de memoria.
    const memoria = {};
    const w = new Wllama({ default: WASM_URL }, {
      parallelDownloads: 2,
      logger: registrador(memoria, this.debug),
    });
    this._w = w;
    const fuente = { url: this.modelUrl, ...(this.draftUrl ? { draftUrl: this.draftUrl } : {}) };
    const t0 = ahora();
    try {
      // 1) descarga o caché
      const enCache = await estaEnCache(w, fuente);
      let total = null;
      const modelo = await w.modelManager.getModelOrDownload(fuente, {
        signal,
        progressCallback: ({ loaded, total: t }) => { total = t; progreso({ fase: 'descarga', loaded, total: t, fromCache: enCache }); },
      });
      total = total ?? modelo.size;
      const tDescarga = ahora();
      signal?.throwIfAborted();
      // 2) carga en la memoria WASM (sin progreso por bytes en wllama: se informa inicio y fin)
      progreso({ fase: 'carga', loaded: 0, total, fromCache: enCache });
      const alAbortar = () => { w.exit().catch(() => {}); };
      signal?.addEventListener('abort', alAbortar, { once: true });
      try {
        await w.loadModel(modelo, this._paramsCarga());
      } finally {
        signal?.removeEventListener('abort', alAbortar);
      }
      signal?.throwIfAborted();
      progreso({ fase: 'carga', loaded: total, total, fromCache: enCache });
      const tCarga = ahora();
      this._detectarModelo();
      // 3) calentamiento: una generación de 1 token (prepara los buffers de cálculo)
      let calentamientoMs = null;
      if (this.warmup) {
        progreso({ fase: 'calentamiento', loaded: 0, total: 1, fromCache: enCache });
        const tc = ahora();
        await w.createChatCompletion({ messages: [{ role: 'user', content: 'Hola' }], max_tokens: 1, temperature: 0, cache_prompt: false, ...this._extrasChat() });
        calentamientoMs = Math.round(ahora() - tc);
        progreso({ fase: 'calentamiento', loaded: 1, total: 1, fromCache: enCache });
      }
      this.infoCarga = {
        fromCache: enCache, bytes: total, descargaMs: Math.round(tDescarga - t0), cargaMs: Math.round(tCarga - tDescarga),
        calentamientoMs, totalMs: Math.round(ahora() - t0), arquitectura: this._arq, hilos: this.nThreads,
        multihilo: this.nThreads > 1 && globalThis.crossOriginIsolated === true, nCtx: this.nCtx,
        memoriaMiB: memoria, speculative: this.speculative, version: safe(() => Wllama.getLibllamaVersion()),
      };
      return this.infoCarga;
    } catch (e) {
      await w.exit().catch(() => {});
      if (this._w === w) this._w = null;
      if (signal?.aborted) throw signal.reason ?? new DOMException('Carga cancelada', 'AbortError');
      throw e;
    }
  }

  /**
   * Comprueba si el equipo puede usar el modelo local. Sin modelo cargado no descarga nada:
   * revisa WASM, hilos y espacio. Con el modelo cargado, genera unas palabras.
   * @returns {Promise<{ok:boolean, detail:string}>}
   */
  async test() {
    if (typeof WebAssembly !== 'object') return { ok: false, detail: 'Este navegador no puede ejecutar el modelo local.' };
    if (!this.loaded) {
      const partes = [];
      const hilos = globalThis.crossOriginIsolated === true;
      partes.push(hilos ? 'puede usar varios núcleos' : 'usará un solo núcleo (la página no está aislada)');
      try {
        const enCache = await estaEnCache(new Wllama({ default: WASM_URL }, { logger: silencioso }), { url: this.modelUrl, draftUrl: this.draftUrl });
        const bytes = Object.values(MODELOS).find((m) => m.url === this.modelUrl || absoluta(m.local) === this.modelUrl)?.bytes;
        const est = await navigator.storage?.estimate?.();
        if (enCache) partes.push('el modelo ya está guardado en este navegador');
        else if (bytes && est && est.quota != null) {
          const libre = est.quota - (est.usage || 0);
          if (libre < bytes * 1.2) return { ok: false, detail: `No hay espacio para guardar el modelo (${mb(libre)} libres, hacen falta ${mb(bytes)}).` };
          partes.push(`${mb(libre)} libres para guardarlo`);
        }
      } catch { /* sin estimación de espacio */ }
      return { ok: true, detail: `El equipo es compatible; el modelo aún no está cargado (${partes.join(', ')}).` };
    }
    const t0 = ahora();
    let texto = '';
    try {
      for await (const ev of this.stream({ messages: [{ role: 'user', content: 'Di solo: listo' }], maxTokens: 6, temperature: 0 })) {
        if (ev.type === 'token') texto += ev.text;
      }
    } catch (e) {
      return { ok: false, detail: `El modelo local no respondió: ${e?.message || e}` };
    }
    const ms = Math.round(ahora() - t0);
    return texto.trim() ? { ok: true, detail: `El modelo local respondió en ${ms} ms.` } : { ok: false, detail: 'El modelo local no devolvió texto.' };
  }

  /**
   * Genera la respuesta en streaming. Una generación a la vez: si llega otra, espera a que la anterior libere el modelo.
   * Cancelar `signal` detiene la generación; el último evento lleva `aborted:true` y la latencia de cancelación.
   * @param {{messages:Mensaje[], maxTokens?:number, temperature?:number, signal?:AbortSignal, turnId?:any, seed?:number}} o
   *   `seed` (opcional) fija el muestreo para comparar corridas con temperatura > 0.
   * @returns {AsyncGenerator<{type:'token', text:string, turnId:any}|{type:'done', stats:EstadisticasTurno, turnId:any}>}
   */
  async *stream({ messages, maxTokens = 200, temperature = 0.7, signal, turnId, seed } = {}) {
    if (!this.loaded) throw new Error('El modelo local no está cargado');
    const w = this._w;
    // turno anterior: esperar a que suelte el modelo (su cancelación ya está en curso si la pidieron)
    const previo = this._cola;
    let liberar;
    this._cola = new Promise((r) => { liberar = r; });
    try {
      await previo;
      const ac = new AbortController();
      const cola = []; let fin = false; let error = null; let esperando = null;
      const despertar = () => { const r = esperando; esperando = null; r?.(); };
      let tAbort = null;
      const alAbortar = () => { if (tAbort === null) tAbort = ahora(); ac.abort(); despertar(); };
      if (signal?.aborted) alAbortar(); else signal?.addEventListener('abort', alAbortar, { once: true });
      const t0 = ahora();
      let tPrimero = null, tUltimo = null, nTrozos = 0, final = null, finishReason = null;
      const temp = temperature ?? 0.7;
      const muestreo = temp <= 0 ? { temperature: 0, top_k: 1 } : { temperature: temp, ...(MUESTREO[this._arq] || MUESTREO._) };
      const prom = ac.signal.aborted ? Promise.resolve() : w.createChatCompletion({
        messages, stream: true, max_tokens: maxTokens, cache_prompt: true, abortSignal: ac.signal,
        ...muestreo, ...(seed != null ? { seed } : {}), ...this._extrasChat(),
        onData: (c) => { cola.push(c); despertar(); },
      });
      prom.then(() => { fin = true; despertar(); }, (e) => { if (!ac.signal.aborted) error = e; fin = true; despertar(); });
      // El turno se libera cuando wllama suelta el modelo, aunque quien consume deje el generador a medias.
      prom.finally(() => liberar()).catch(() => {});

      try {
        while (true) {
          if (ac.signal.aborted) break;
          if (!cola.length) {
            if (fin) break;
            await new Promise((r) => { esperando = r; });
            continue;
          }
          const c = cola.shift();
          if (c.timings) final = c;
          const ch = c.choices?.[0];
          if (ch?.finish_reason) finishReason = ch.finish_reason;
          const txt = ch?.delta?.content;
          if (txt) {
            const t = ahora();
            if (tPrimero === null) tPrimero = t;
            tUltimo = t; nTrozos++;
            yield { type: 'token', text: txt, turnId };
          }
        }
      } finally {
        // salida temprana (break del consumidor o cancelación): soltar el modelo antes de liberar el turno
        if (!fin) { if (tAbort === null) tAbort = ahora(); ac.abort(); despertar(); }
        await prom.catch(() => {});
        signal?.removeEventListener('abort', alAbortar);
      }
      const tLibre = ahora();
      if (error) throw error;
      const tm = final?.timings || {};
      const tokens = tm.predicted_n ?? nTrozos;
      const draftN = tm.draft_n ?? 0, draftAccepted = tm.draft_n_accepted ?? 0;
      /** @type {EstadisticasTurno} */
      const stats = {
        ttftMs: tPrimero === null ? null : Math.round(tPrimero - t0),
        promptTokens: (tm.prompt_n ?? 0) + (tm.cache_n ?? 0),
        cachedTokens: tm.cache_n ?? 0,
        promptMs: tm.prompt_ms != null ? Math.round(tm.prompt_ms) : null,
        tokens,
        tokPerSec: tm.predicted_per_second != null ? round1(tm.predicted_per_second)
          : (tPrimero !== null && tUltimo > tPrimero ? round1((nTrozos - 1) / ((tUltimo - tPrimero) / 1000)) : null),
        decodeMs: tm.predicted_ms != null ? Math.round(tm.predicted_ms) : (tPrimero !== null ? Math.round(tUltimo - tPrimero) : null),
        draftN, draftAccepted, acceptRate: draftN > 0 ? Math.round((draftAccepted / draftN) * 1000) / 1000 : null,
        speculative: this.speculative,
        aborted: tAbort !== null,
        abortLatencyMs: tAbort !== null ? Math.round(tLibre - tAbort) : null,
        finishReason: tAbort !== null ? 'abort' : finishReason,
        totalMs: Math.round(tLibre - t0),
        turnId,
      };
      yield { type: 'done', stats, turnId };
    } finally {
      liberar();
    }
  }

  /**
   * (Opcional, fuera de la interfaz común) Lee por adelantado un prompt —sistema, historial y lo que el usuario
   * lleva dicho— para que el siguiente stream() con el mismo comienzo solo procese lo nuevo (§10 del PROMPT_MAESTRO).
   * No produce texto visible. Comparte el turno con stream(): no corre a la vez que una respuesta.
   * @param {{messages:Mensaje[], signal?:AbortSignal}} o
   * @returns {Promise<{promptTokens:number, cachedTokens:number, promptMs:number|null, aborted:boolean}>}
   */
  async prepare({ messages, signal } = {}) {
    let st = null;
    for await (const ev of this.stream({ messages, maxTokens: 1, temperature: 0, signal, turnId: 'preparar' })) if (ev.type === 'done') st = ev.stats;
    return { promptTokens: st?.promptTokens ?? 0, cachedTokens: st?.cachedTokens ?? 0, promptMs: st?.promptMs ?? null, aborted: !!st?.aborted };
  }

  /** Libera la memoria WASM (termina los workers de wllama). El archivo sigue en la caché OPFS. */
  async unload() {
    const w = this._w;
    this._w = null;
    if (w) await w.exit().catch(() => {});
  }

  /** Borra el modelo de la caché del navegador (OPFS). */
  async borrarCache() {
    const w = this._w || new Wllama({ default: WASM_URL }, { logger: silencioso });
    const modelos = await w.modelManager.getModels({ includeInvalid: true });
    for (const m of modelos) if (m.url === this.modelUrl) await m.remove();
  }

  _paramsCarga() {
    const tipo = SPEC_TYPE[this.speculative];
    // specParams sustituye (no se mezcla con) los valores por defecto; {} = los valores internos de llama.cpp
    const spec = tipo ? { spec_type: tipo, ...(this.specParams ?? PARAMS_ESPECULACION[this.speculative] ?? {}) } : {};
    return {
      n_ctx: this.nCtx,
      n_threads: this.nThreads,
      n_batch: this.nBatch,
      n_ubatch: Math.min(this.nBatch, 512),
      n_parallel: 1,
      n_gpu_layers: this.gpuLayers,
      cache_type_k: this.cacheType,
      cache_type_v: this.cacheType,
      ...(this.cacheType !== 'f16' ? { flash_attn: true } : {}),
      log_level: this.debug ? LogLevel.DEBUG : LogLevel.INFO,
      reasoning_format: 'deepseek',
      ...spec,
    };
  }

  _detectarModelo() {
    let arq = '_';
    try {
      const md = this._w.getModelMetadata?.()?.meta || {};
      arq = md['general.architecture'] || arq;
    } catch { /* sin metadatos */ }
    this._arq = MUESTREO[arq] ? arq : '_';
    this._arqReal = arq;
    let plantilla = '';
    try { plantilla = this._w.getChatTemplate() || ''; } catch { /* sin plantilla */ }
    // Qwen3 y similares: pensamiento apagado (respuesta directa, sin bloque <think>)
    this._kwargs = plantilla.includes('enable_thinking') ? { enable_thinking: false } : undefined;
  }

  _extrasChat() {
    return this._kwargs ? { chat_template_kwargs: this._kwargs } : {};
  }
}

/**
 * Configuración recomendada según el equipo.
 * Especulación: apagada. Regla (benchmarks/llm-resumen.mjs): se activaría solo si en la PC débil sube los tokens/s
 * ≥ 10 % con greedy y con 0.7, sin empeorar la primera palabra > 10 % y con salida greedy idéntica. Medido con
 * n-gramas (simple y mod, varias configuraciones): igual salida, aceptación 16-42 %, pero 3-41 % MÁS LENTO en CPU
 * (resultados/llm-spec-*.json). No hay modelo borrador más pequeño de la misma familia para LFM2.5-350M.
 * nBatch: 32 en PC débil y 64 en las demás (cancelación rápida durante la lectura del prompt; resultados/llm-lote-*.json).
 * @param {{hardwareConcurrency?:number, deviceMemory?:number, weakPc?:boolean}} o
 * @returns {{nThreads:number, nCtx:number, speculative:'off'|'ngram-simple'|'ngram-mod'|'draft', nBatch:number, weakPc:boolean}}
 */
export function recommendedConfig({ hardwareConcurrency, deviceMemory, weakPc } = {}) {
  const nucleos = hardwareConcurrency ?? (globalThis.navigator?.hardwareConcurrency || 2);
  const memoria = deviceMemory ?? (globalThis.navigator?.deviceMemory || 4);
  const debil = weakPc ?? (nucleos <= 4 || memoria <= 4);
  const aislada = globalThis.crossOriginIsolated !== false; // en Node (sin navegador) no limita
  // Dejar núcleos para audio, rostro y voz: nunca más de 4 ni más de la mitad.
  let nThreads = Math.min(4, Math.max(1, Math.floor(nucleos / 2)));
  if (debil) nThreads = Math.min(nThreads, 2);
  if (!aislada) nThreads = 1;
  const nCtx = memoria <= 2 ? 1024 : 2048;
  return { nThreads, nCtx, speculative: 'off', nBatch: debil ? 32 : 64, weakPc: debil };
}

// ——— utilidades ———

const silencioso = { ...LoggerWithoutDebug, log: () => {}, info: () => {}, warn: () => {}, debug: () => {} };

/** Registro que guarda los tamaños de memoria que informa llama.cpp (MiB) y solo deja pasar errores. */
function registrador(memoria, debug) {
  const PATRONES = [
    ['modelo', /CPU model buffer size\s*=\s*([\d.]+) MiB/], ['kv', /CPU KV buffer size\s*=\s*([\d.]+) MiB/],
    ['recurrente', /CPU RS buffer size\s*=\s*([\d.]+) MiB/], ['computo', /CPU compute buffer size\s*=\s*([\d.]+) MiB/],
  ];
  const mirar = (args) => {
    const t = args.map(String).join(' ');
    for (const [k, re] of PATRONES) { const m = re.exec(t); if (m) memoria[k] = (memoria[k] || 0) + Number(m[1]); }
  };
  const pasar = (f) => (...a) => { mirar(a); if (debug) f(...a); };
  return { debug: pasar(console.debug), log: pasar(console.log), info: pasar(console.info), warn: pasar(console.warn), error: (...a) => { mirar(a); console.error(...a); } };
}

function absoluta(u) {
  if (!u) return u;
  try { return new URL(u, globalThis.location?.href).href; } catch { return u; }
}

async function estaEnCache(w, fuente) {
  try {
    const modelos = await w.modelManager.getModels();
    return modelos.some((m) => m.url === fuente.url && m.draftUrl === fuente.draftUrl);
  } catch { return false; }
}

function mb(b) { return `${Math.round(b / 1048576)} MB`; }
function round1(x) { return Math.round(x * 10) / 10; }
function safe(f) { try { return f(); } catch { return null; } }
