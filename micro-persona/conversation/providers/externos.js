// Proveedores EXTERNOS opcionales (apagados por defecto): DeepSeek, cualquier endpoint compatible con OpenAI,
// llama.cpp server y Ollama. La clave o el endpoint los pone la persona usuaria; viven solo en su equipo
// (IndexedDB) y solo viajan al proveedor que ella configuró. Nunca se escriben en registros ni en errores.
//
// Misma interfaz que LocalLlmProvider: load(), test(), stream({messages, maxTokens, temperature, signal, turnId}),
// unload(), label. Los errores llevan `tipo`: red | tiempo | auth | cuota | servidor | formato | cancelado.

export const PRESETS = Object.freeze({
  deepseek: { nombre: 'DeepSeek', api: 'openai', baseUrl: 'https://api.deepseek.com', modelo: 'deepseek-chat', necesitaClave: true },
  openai: { nombre: 'Compatible con OpenAI', api: 'openai', baseUrl: 'https://api.openai.com/v1', modelo: '', necesitaClave: true },
  ollama: { nombre: 'Ollama', api: 'ollama', baseUrl: 'http://127.0.0.1:11434', modelo: 'qwen3-1.7b-local', necesitaClave: false },
  llamacpp: { nombre: 'llama.cpp', api: 'openai', baseUrl: 'http://127.0.0.1:8080/v1', modelo: 'local', necesitaClave: false },
  personalizado: { nombre: 'Personalizado', api: 'openai', baseUrl: '', modelo: '', necesitaClave: false },
});

export class ErrorProveedor extends Error {
  constructor(tipo, mensaje) { super(mensaje); this.name = 'ErrorProveedor'; this.tipo = tipo; }
}

const MENSAJES = {
  red: 'No se pudo conectar con la IA externa.',
  tiempo: 'La IA externa tardó demasiado en responder.',
  auth: 'La IA externa rechazó la clave.',
  cuota: 'La IA externa no tiene saldo o alcanzó su límite.',
  servidor: 'La IA externa tuvo un error.',
  formato: 'La respuesta de la IA externa no se entendió.',
};

function porEstado(status) {
  if (status === 401 || status === 403) return 'auth';
  if (status === 402 || status === 429) return 'cuota';
  if (status >= 500) return 'servidor';
  return 'formato';
}

const unir = (base, ruta) => base.replace(/\/+$/, '') + ruta;

/** Señal que se cancela por la del llamador o por tiempo de espera hasta el primer byte. */
function senalCon(signal, ms) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(new ErrorProveedor('tiempo', MENSAJES.tiempo)), ms);
  const fuera = () => ctl.abort(signal.reason);
  if (signal) { if (signal.aborted) fuera(); else signal.addEventListener('abort', fuera, { once: true }); }
  return { signal: ctl.signal, listo: () => clearTimeout(t), limpiar: () => { clearTimeout(t); signal?.removeEventListener('abort', fuera); } };
}

async function* lineas(resp, signal) {
  const rd = resp.body.getReader(); const dec = new TextDecoder(); let buf = '';
  try {
    for (;;) {
      if (signal?.aborted) throw new ErrorProveedor('cancelado', 'Cancelado');
      const { value, done } = await rd.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).replace(/\r$/, ''); buf = buf.slice(i + 1); yield l; }
    }
    if (buf.trim()) yield buf;
  } finally { try { rd.releaseLock(); } catch {} }
}

export class ProveedorExterno {
  /** @param {{preset?:string, nombre?:string, api?:'openai'|'ollama', baseUrl:string, modelo:string, clave?:string, timeoutMs?:number}} c */
  constructor(c) {
    const p = PRESETS[c.preset] || PRESETS.personalizado;
    this.id = 'externa';
    this.preset = c.preset || 'personalizado';
    this.nombre = (c.nombre || p.nombre).slice(0, 40);
    this.api = c.api || p.api;
    this.baseUrl = String(c.baseUrl || p.baseUrl).trim();
    this.modelo = String(c.modelo || p.modelo).trim();
    Object.defineProperty(this, '_clave', { value: c.clave || '', enumerable: false }); // no sale en JSON ni en registros
    // Ollama carga el modelo en la primera petición: con el equipo ocupado tarda más de 20 s (medido: >20 s en frío).
    this.timeoutMs = c.timeoutMs || (this.api === 'ollama' ? 90000 : 20000);
    if (!/^https?:\/\//.test(this.baseUrl)) throw new ErrorProveedor('formato', 'La dirección de la IA externa no es válida.');
  }

  get label() { return `IA externa: ${this.nombre}`; }
  get loaded() { return true; }
  async load() {}
  async unload() {}
  toJSON() { return { preset: this.preset, nombre: this.nombre, api: this.api, baseUrl: this.baseUrl, modelo: this.modelo }; }

  _cabeceras() {
    const h = { 'content-type': 'application/json' };
    if (this._clave) h.authorization = `Bearer ${this._clave}`;
    return h;
  }

  async _fetch(ruta, cuerpo, signal, metodo = 'POST') {
    const s = senalCon(signal, this.timeoutMs);
    let r;
    try {
      r = await fetch(unir(this.baseUrl, ruta), { method: metodo, headers: this._cabeceras(), body: cuerpo ? JSON.stringify(cuerpo) : undefined, signal: s.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    } catch (e) {
      s.limpiar();
      if (signal?.aborted) throw new ErrorProveedor('cancelado', 'Cancelado');
      if (e instanceof ErrorProveedor) throw e;
      if (s.signal.reason instanceof ErrorProveedor) throw s.signal.reason;
      throw new ErrorProveedor('red', MENSAJES.red);
    }
    s.listo();
    if (!r.ok) { s.limpiar(); const tipo = porEstado(r.status); throw new ErrorProveedor(tipo, `${MENSAJES[tipo]} (HTTP ${r.status})`); }
    return { r, limpiar: s.limpiar };
  }

  /** Prueba de conexión barata: Ollama lista sus modelos (no carga nada); OpenAI pide 1 token. */
  async test({ signal } = {}) {
    try {
      if (this.api === 'ollama') {
        const { r, limpiar } = await this._fetch('/api/tags', null, signal, 'GET');
        const j = await r.json().catch(() => null); limpiar();
        const hay = j?.models?.some((m) => m.name === this.modelo || m.model === this.modelo || m.name === `${this.modelo}:latest`);
        return hay ? { ok: true, detail: `Conectado a ${this.nombre} (${this.modelo}).` } : { ok: false, detail: `${this.nombre} responde, pero no tiene el modelo «${this.modelo}».` };
      }
      const { r, limpiar } = await this._fetch('/chat/completions', { model: this.modelo, messages: [{ role: 'user', content: 'Hola' }], max_tokens: 1, stream: false }, signal);
      const j = await r.json().catch(() => null); limpiar();
      return j?.choices ? { ok: true, detail: `Conectado a ${this.nombre}.` } : { ok: false, detail: MENSAJES.formato };
    } catch (e) {
      return { ok: false, detail: e.message, tipo: e.tipo };
    }
  }

  /** Deja el modelo listo antes de la primera pregunta. Ollama: carga el modelo sin generar (POST /api/generate sin prompt). */
  async prepare({ signal } = {}) {
    if (this.api !== 'ollama') return;
    const prev = this.timeoutMs; this.timeoutMs = Math.max(prev, 180000);
    try { const { r, limpiar } = await this._fetch('/api/generate', { model: this.modelo, keep_alive: '15m' }, signal); await r.text().catch(() => {}); limpiar(); }
    finally { this.timeoutMs = prev; }
  }

  /** Streaming de la respuesta. Último evento: {type:'done', stats}. */
  async *stream({ messages, maxTokens = 220, temperature = 0.6, signal, turnId } = {}) {
    const t0 = performance.now(); let ttft = null, tokens = 0, textoTotal = '';
    let usoTokens = null;
    if (this.api === 'ollama') {
      const { r, limpiar } = await this._fetch('/api/chat', { model: this.modelo, messages, stream: true, think: false, keep_alive: '15m', options: { num_predict: maxTokens, temperature } }, signal);
      try {
        for await (const l of lineas(r, signal)) {
          if (!l.trim()) continue;
          let j; try { j = JSON.parse(l); } catch { throw new ErrorProveedor('formato', MENSAJES.formato); }
          if (j.error) throw new ErrorProveedor('servidor', MENSAJES.servidor);
          const txt = j.message?.content || '';
          if (txt) { if (ttft == null) ttft = performance.now() - t0; tokens++; textoTotal += txt; yield { type: 'token', text: txt, turnId }; }
          if (j.done) { usoTokens = j.eval_count ?? null; break; }
        }
      } finally { limpiar(); }
    } else {
      const { r, limpiar } = await this._fetch('/chat/completions', { model: this.modelo, messages, max_tokens: maxTokens, temperature, stream: true }, signal);
      try {
        for await (const l of lineas(r, signal)) {
          if (!l.startsWith('data:')) continue;
          const d = l.slice(5).trim();
          if (d === '[DONE]') break;
          let j; try { j = JSON.parse(d); } catch { throw new ErrorProveedor('formato', MENSAJES.formato); }
          if (j.usage?.completion_tokens) usoTokens = j.usage.completion_tokens;
          const txt = j.choices?.[0]?.delta?.content || '';
          if (txt) { if (ttft == null) ttft = performance.now() - t0; tokens++; textoTotal += txt; yield { type: 'token', text: txt, turnId }; }
        }
      } finally { limpiar(); }
    }
    const total = performance.now() - t0;
    const n = usoTokens ?? tokens;
    yield { type: 'done', turnId, stats: { ttftMs: ttft, tokens: n, tokensAprox: usoTokens == null, tokPerSec: ttft != null && total > ttft ? n / ((total - ttft) / 1000) : null, totalMs: total, proveedor: this.label } };
  }
}
