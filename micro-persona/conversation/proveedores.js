// Selección del proveedor de lenguaje:
//  - Si la persona configuró una IA externa (interruptor «Usar IA externa (opcional)», apagado por defecto) y su
//    prueba de conexión pasa, se usa esa.
//  - Si no, la IA LOCAL en el navegador (wllama, sin clave ni servidor).
//  - Si la externa falla a mitad de sesión (red, cuota, tiempo), se cambia a la local con un aviso discreto.
// La configuración (con la clave) se guarda solo en IndexedDB de este equipo; nunca se registra.
import { leer, guardar, borrar } from '../persistence/idb.js';
import { ProveedorExterno, PRESETS } from './providers/externos.js';

const CLAVE_AJUSTE = 'ia-externa';

export class ResolverProveedor extends EventTarget {
  /** @param {{crearLocal: () => any}} o  fábrica del proveedor local (se crea al primer uso) */
  constructor({ crearLocal }) {
    super();
    this.crearLocal = crearLocal;
    this.local = null;
    this.externo = null;
    this.activo = null;
    this.config = null;
    this.fallos = 0;
  }

  /** Configuración guardada (sin exponer la clave: solo si existe). */
  async leerConfig() {
    this.config = (await leer('ajustes', CLAVE_AJUSTE)) || { activa: false, preset: 'deepseek', ...PRESETS.deepseek, clave: '' };
    return { ...this.config, clave: undefined, tieneClave: !!this.config.clave };
  }

  /** Guarda la configuración. Si `clave` viene vacía y ya había una, se conserva la anterior. */
  async guardarConfig({ activa, preset, nombre, baseUrl, modelo, clave }) {
    const prev = this.config || (await leer('ajustes', CLAVE_AJUSTE)) || {};
    const base = PRESETS[preset] || PRESETS.personalizado;
    this.config = { activa: !!activa, preset, api: base.api, nombre: nombre || base.nombre, baseUrl: baseUrl || base.baseUrl, modelo: modelo || base.modelo, clave: clave ? String(clave).trim() : prev.clave || '' };
    await guardar('ajustes', CLAVE_AJUSTE, this.config);
  }

  async borrarConfig() { await borrar('ajustes', CLAVE_AJUSTE); this.config = null; this.externo = null; }

  /** Prueba una configuración sin guardarla. */
  async probar(cfg, { signal } = {}) {
    try {
      const prev = this.config || {};
      const p = new ProveedorExterno({ ...cfg, clave: cfg.clave || prev.clave });
      return await p.test({ signal });
    } catch (e) { return { ok: false, detail: e.message }; }
  }

  _local() { if (!this.local) this.local = this.crearLocal(); return this.local; }

  /**
   * Decide el proveedor activo. Con IA externa activa: prueba de conexión; si falla, local.
   * @returns {Promise<{proveedor:any, etiqueta:string, motivo:string|null}>}
   */
  async resolver({ signal } = {}) {
    await this.leerConfig();
    let motivo = null;
    if (this.config.activa) {
      try {
        const ext = new ProveedorExterno(this.config);
        const r = await ext.test({ signal });
        if (r.ok) { this.externo = ext; return this._activar(ext, null); }
        motivo = `${r.detail} Se usa la IA local.`;
      } catch (e) { motivo = `${e.message} Se usa la IA local.`; }
    }
    return this._activar(this._local(), motivo);
  }

  _activar(p, motivo) {
    const cambio = this.activo !== p;
    this.activo = p;
    if (cambio) this.dispatchEvent(new CustomEvent('cambio', { detail: { etiqueta: p.label, id: p.id, motivo } }));
    return { proveedor: p, etiqueta: p.label, motivo };
  }

  get etiqueta() { return this.activo?.label || 'IA local en tu equipo'; }
  get esLocal() { return this.activo?.id === 'local'; }

  /**
   * Stream con respaldo: si la externa falla antes del primer token, el mismo turno sigue con la local; si falla
   * después, se cierra el turno con lo dicho y los siguientes van a la local.
   * @param {object} args los de provider.stream  @param {{onCargaLocal?:Function}} [o]
   */
  async *stream(args, { onCargaLocal } = {}) {
    const p = this.activo || this._local();
    let dio = false;
    try {
      for await (const ev of p.stream(args)) { if (ev.type === 'token') dio = true; yield ev; }
      return;
    } catch (e) {
      if (p.id === 'local' || e?.tipo === 'cancelado' || args.signal?.aborted) throw e;
      this.fallos++;
      const aviso = `${e.message || 'La IA externa falló.'} Se cambió a la IA local.`;
      this._activar(this._local(), aviso);
      this.dispatchEvent(new CustomEvent('aviso', { detail: { mensaje: aviso, tipo: e.tipo || 'red' } }));
      if (dio) { yield { type: 'corte', motivo: aviso }; return; }
    }
    const local = this._local();
    if (!local.loaded) await local.load({ onProgress: onCargaLocal, signal: args.signal });
    yield* local.stream(args);
  }
}
