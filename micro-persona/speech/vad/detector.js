// Máquina de estados del detector de voz (sin dependencias: recibe la probabilidad de voz de Silero por trama).
// Corre dentro del worker del VAD; se prueba sola en Node (tests/unit/escucha-detector.test.mjs).
//
// Estados: 'silencio' → 'confirmando' (solo mientras habla el personaje) → 'voz' → 'silencio'.
// - Histéresis: la voz empieza con p ≥ umbralInicio y sigue mientras p ≥ umbralFin.
// - «Redención»: una pausa corta no cierra el turno; hacen falta redencionMs seguidos por debajo de umbralFin.
// - Voz mínima: un turno con menos de minVozMs de tramas claramente de voz se descarta ('muy-corto').
// - Relleno previo: se guardan prePadMs de audio antes del inicio (las primeras sílabas suelen quedar bajo el umbral).
// - Personaje hablando: hace falta confirmarAvatarMs seguidos por encima de umbralInicioAvatar (interrupción real,
//   no eco ni un golpe). Tras callar el personaje, el criterio estricto sigue colaEcoMs (el parlante va atrasado).
// - Semidúplex: mientras habla el personaje (y colaEcoMs después) se ignora el micrófono.
// - Pulsar para hablar: el turno lo abren y cierran pulsar(true/false); el VAD solo comprueba que hubo voz.

export const HZ = 16000;

/** Valores por defecto (todos configurables). */
export const VAD_DEFECTO = Object.freeze({
  umbralInicio: 0.5,        // p para empezar a considerar voz
  umbralFin: 0.35,          // p por debajo de la cual cuenta como silencio (histéresis)
  minVozMs: 250,            // voz efectiva mínima para no descartar el turno
  redencionMs: 700,         // silencio seguido que cierra el turno
  prePadMs: 320,            // audio previo al inicio que se incluye
  postPadMs: 160,           // silencio final que se conserva
  maxTurnoMs: 28000,        // tope (Whisper procesa ventanas de 30 s)
  umbralInicioAvatar: 0.8,  // mientras habla el personaje
  confirmarAvatarMs: 300,   // tiempo seguido por encima de umbralInicioAvatar para confirmar una interrupción
  colaEcoMs: 600,           // criterio estricto que se mantiene tras callar el personaje
  maxPausaMs: 400,          // las pausas internas más largas se acortan a esto en el audio que va al STT (Whisper
                            // tiende a cortar la transcripción tras una pausa larga, p. ej. al pulsar para hablar)
});

/**
 * @typedef {{tipo:'voz-inicio', turnoId:number, muestra:number, duranteAvatar:boolean}
 *   | {tipo:'voz-fin', turnoId:number, muestraIni:number, muestraFin:number, vozMs:number, audio:Float32Array, duranteAvatar:boolean, motivo:string}
 *   | {tipo:'descartado', turnoId:number|null, motivo:string, duranteAvatar:boolean}} EventoVad
 */

export class DetectorVoz {
  /** @param {Partial<typeof VAD_DEFECTO>} [cfg] @param {number} [tramaN] */
  constructor(cfg = {}, tramaN = 512) {
    this.tramaN = tramaN;
    this.tramaMs = (tramaN / HZ) * 1000;
    this.configurar(cfg);
    this.modo = 'continuo';
    this.avatar = false;
    this.semiduplex = false;
    this.finAvatarMuestra = -Infinity;   // muestra en la que calló el personaje
    this.siguienteId = 1;
    /** @type {WeakMap<Float32Array, number>} probabilidad de cada trama (para acortar pausas) */ this.probs = new WeakMap();
    this.reiniciar();
  }

  /** @param {Partial<typeof VAD_DEFECTO>} cfg */
  configurar(cfg = {}) {
    this.cfg = { ...VAD_DEFECTO, ...(this.cfg || {}), ...cfg };
    const c = this.cfg;
    if (!(c.umbralFin <= c.umbralInicio)) throw new Error('umbralFin debe ser ≤ umbralInicio (histéresis).');
    this.preN = Math.ceil(c.prePadMs / this.tramaMs);
  }

  reiniciar() {
    this.estado = 'silencio';
    /** @type {Float32Array[]} */ this.previo = [];
    /** @type {Float32Array[]} */ this.tramas = [];
    this.turnoId = null;
    this.muestraIni = 0;
    this.vozTramas = 0; this.silTramas = 0; this.confTramas = 0; this.fallos = 0;
    this.ultimaVoz = 0;           // índice (en this.tramas) tras la última trama con voz
    this.turnoAvatar = false;
    this.pulsando = false;
  }

  /** ¿Rige el criterio estricto (personaje hablando o su cola de eco)? */
  estricto(muestra) {
    return this.avatar || (muestra - this.finAvatarMuestra) < (this.cfg.colaEcoMs / 1000) * HZ;
  }

  /** @param {boolean} b @param {number} muestra @returns {EventoVad[]} */
  setAvatar(b, muestra) {
    const ev = [];
    if (this.avatar && !b) this.finAvatarMuestra = muestra;
    this.avatar = !!b;
    if (b && this.semiduplex && this.estado !== 'silencio' && this.modo === 'continuo') {
      ev.push({ tipo: 'descartado', turnoId: this.turnoId, motivo: 'semiduplex', duranteAvatar: this.turnoAvatar });
      this.reiniciar();
    }
    return ev;
  }

  setSemiduplex(b) { this.semiduplex = !!b; }

  /** @param {'continuo'|'pulsar'} modo */
  setModo(modo) {
    if (modo !== 'continuo' && modo !== 'pulsar') throw new Error(`Modo desconocido: ${modo}`);
    this.modo = modo; this.reiniciar();
  }

  /** Copia del audio acumulado del turno en curso (para una transcripción parcial), o null. */
  instantanea() {
    if (this.estado !== 'voz' || !this.tramas.length) return null;
    return this.audio(this.tramas.length);
  }

  /** Abandona el turno en curso sin emitir nada. */
  cancelar() { const habia = this.estado !== 'silencio'; this.reiniciar(); return habia; }

  /** Pulsar para hablar. @returns {EventoVad[]} */
  pulsar(activo, muestra) {
    if (this.modo !== 'pulsar') return [];
    if (activo && !this.pulsando) {
      this.pulsando = true;
      this.estado = 'voz';
      this.turnoId = this.siguienteId++;
      this.tramas = this.previo.slice(-Math.ceil(120 / this.tramaMs));   // un poco de audio previo (reacción del dedo)
      this.muestraIni = muestra - this.tramas.length * this.tramaN;
      this.vozTramas = 0; this.turnoAvatar = this.avatar;
      return [{ tipo: 'voz-inicio', turnoId: this.turnoId, muestra, duranteAvatar: this.turnoAvatar }];
    }
    if (!activo && this.pulsando) {
      this.pulsando = false;
      return this.cerrar(muestra, 'pulsar', true);
    }
    return [];
  }

  /**
   * Procesa una trama.
   * @param {number} p probabilidad de voz (0–1) de Silero
   * @param {Float32Array} trama 512 muestras a 16 kHz
   * @param {number} muestra índice absoluto de la primera muestra de la trama
   * @returns {EventoVad[]}
   */
  procesar(p, trama, muestra) {
    const c = this.cfg;
    const fin = muestra + trama.length;
    this.probs.set(trama, p);
    if (this.modo === 'pulsar') {
      this.previo.push(trama); if (this.previo.length > this.preN) this.previo.shift();
      if (this.pulsando) {
        this.tramas.push(trama);
        if (p >= c.umbralInicio) this.vozTramas++;
        if (this.tramas.length * this.tramaMs >= c.maxTurnoMs) { this.pulsando = false; return this.cerrar(fin, 'largo', true); }
      }
      return [];
    }
    const estricto = this.estricto(muestra);
    if (this.semiduplex && estricto) {             // semidúplex: el micrófono no cuenta mientras habla el personaje
      if (this.estado !== 'silencio') this.reiniciar();
      this.previo = [];
      return [];
    }
    switch (this.estado) {
      case 'silencio': {
        const umbral = estricto ? c.umbralInicioAvatar : c.umbralInicio;
        if (p >= umbral) {
          this.tramas = this.previo.concat([trama]);
          this.previo = [];
          this.muestraIni = fin - this.tramas.length * this.tramaN;
          this.vozTramas = 1; this.silTramas = 0; this.ultimaVoz = this.tramas.length;
          if (estricto) { this.estado = 'confirmando'; this.confTramas = 1; this.fallos = 0; return this.confirmarSiBasta(muestra); }
          return this.abrir(muestra, false);
        }
        this.previo.push(trama); if (this.previo.length > this.preN) this.previo.shift();
        return [];
      }
      case 'confirmando': {
        this.tramas.push(trama);
        if (p >= c.umbralInicioAvatar) {
          this.confTramas++; this.vozTramas++; this.fallos = 0; this.ultimaVoz = this.tramas.length;
          return this.confirmarSiBasta(muestra);
        }
        // un hueco de una trama se tolera; más, y no era una interrupción
        if (++this.fallos > 1 || p < c.umbralFin) {
          const guardar = this.tramas.slice(-this.preN);
          this.reiniciar(); this.previo = guardar;
        }
        return [];
      }
      case 'voz': {
        this.tramas.push(trama);
        if (p >= c.umbralFin) {
          this.silTramas = 0; this.ultimaVoz = this.tramas.length;
          if (p >= c.umbralInicio) this.vozTramas++;
        } else if (++this.silTramas * this.tramaMs >= c.redencionMs) {
          return this.cerrar(fin, 'silencio', false);
        }
        if (this.tramas.length * this.tramaMs >= c.maxTurnoMs) return this.cerrar(fin, 'largo', false);
        return [];
      }
      default: return [];
    }
  }

  confirmarSiBasta(muestra) {
    if (this.confTramas * this.tramaMs >= this.cfg.confirmarAvatarMs) return this.abrir(muestra, true);
    return [];
  }

  abrir(muestra, duranteAvatar) {
    this.estado = 'voz';
    this.turnoId = this.siguienteId++;
    this.turnoAvatar = duranteAvatar || this.avatar;
    return [{ tipo: 'voz-inicio', turnoId: this.turnoId, muestra, duranteAvatar: this.turnoAvatar }];
  }

  /** Cierra el turno: voz-fin con el audio (recortado al último tramo con voz + postPad) o descartado. */
  cerrar(muestraFin, motivo, pulsado) {
    const c = this.cfg;
    const id = this.turnoId, duranteAvatar = this.turnoAvatar;
    const vozMs = this.vozTramas * this.tramaMs;
    let ev;
    if (vozMs < c.minVozMs) {
      ev = [{ tipo: 'descartado', turnoId: id, motivo: pulsado ? 'sin-voz' : 'muy-corto', duranteAvatar }];
    } else {
      const n = pulsado ? this.tramas.length : Math.min(this.tramas.length, this.ultimaVoz + Math.ceil(c.postPadMs / this.tramaMs));
      const audio = this.audio(n);
      ev = [{ tipo: 'voz-fin', turnoId: id, muestraIni: this.muestraIni, muestraFin, vozMs, audio, duranteAvatar, motivo }];
    }
    const cola = this.tramas.slice(-this.preN);
    this.reiniciar();
    if (!pulsado) this.previo = cola.slice(-Math.ceil(this.cfg.prePadMs / this.tramaMs));
    return ev;
  }
}

DetectorVoz.prototype.audio = function audio(n) {
  const max = Math.ceil(this.cfg.maxPausaMs / this.tramaMs), umbral = this.cfg.umbralFin;
  const elegidas = [];
  let sil = 0;
  for (let i = 0; i < n; i++) {
    const p = this.probs.get(this.tramas[i]);
    if (p !== undefined && p < umbral) { if (++sil > max) continue; } else sil = 0;
    elegidas.push(this.tramas[i]);
  }
  return unir(elegidas, elegidas.length);
};

/** Concatena las n primeras tramas. */
export function unir(tramas, n) {
  let total = 0; for (let i = 0; i < n; i++) total += tramas[i].length;
  const out = new Float32Array(total);
  let o = 0; for (let i = 0; i < n; i++) { out.set(tramas[i], o); o += tramas[i].length; }
  return out;
}
