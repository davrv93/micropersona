// Animation Mixer por capas (§16):
//   FinalPose(t) = BasePose + Idle(t) [respiración] + Head(t) [micromovimiento + gestos + acompañar la mirada]
//                + Eye(t) [parpadeo + mirada con sacadas] + Expression(t) [perfil con fundido] + Lip(t) [visemas]
// con pesos dinámicos y límites anatómicos. Determinista: con la misma semilla y los mismos tiempos y eventos da
// la misma secuencia (pruebas en tests/unit/mixer.test.mjs). El reloj lo pone quien llama (ms); los labios
// leen la posición REAL del audio que les pasa el reloj de audio (speech/audio-clock), nunca un temporizador.
import { BIBLIOTECA, GESTOS, PERFILES, rng, curva } from './motion-library.js';
import { bocaEn, limitarBoca, TABLA_BOCA } from './visemas-boca.js';

/** Parámetros de pose del renderer (misma lista y valores neutros que POSE_NEUTRA de retargeting-retrato.js). */
export const POSE_NEUTRA = Object.freeze({
  headYaw: 0, headPitch: 0, headRoll: 0, headX: 0, headY: 0, breath: 0,
  blinkL: 0, blinkR: 0, eyeWide: 0, gazeX: 0, gazeY: 0,
  browInnerUp: 0, browOuterUpL: 0, browOuterUpR: 0, browDown: 0,
  smile: 0, frown: 0, jawOpen: 0, mouthWide: 0, mouthRound: 0, lipsClosed: 0, upperLipUp: 0, lowerLipDown: 0,
});

const smooth = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

/** Límites finales de la pose (grados y fracciones). Más estrechos que los del renderer. */
export const LIMITES_POSE = Object.freeze({
  headYaw: [-7, 7], headPitch: [-5, 5], headRoll: [-5, 5], headX: [-0.03, 0.03], headY: [-0.03, 0.03],
  gazeX: [-0.85, 0.85], gazeY: [-0.75, 0.75], smile: [0, 1], frown: [0, 0.9], browInnerUp: [0, 1], browOuterUpL: [0, 0.85],
  browOuterUpR: [0, 0.85], browDown: [0, 0.5], eyeWide: [0, 0.6],
});

/** Emociones (capa aparte del perfil): las decide el análisis de sentimiento del turno y se mantienen mientras la
 * persona piensa y habla, con subida y bajada suaves. Valores con intensidad 1; se escalan por la del turno. */
export const EMOCIONES = Object.freeze({
  alegria: { smile: 0.95, eyeWide: -0.18, browInnerUp: 0.08 },
  preocupacion: { browInnerUp: 0.95, frown: 0.8, eyeWide: 0.06 },
  sorpresa: { browInnerUp: 0.8, browOuterUpL: 0.75, browOuterUpR: 0.75, eyeWide: 0.55, smile: 0.12 },
  interes: { smile: 0.4, browInnerUp: 0.32 },
});

/** Muelle críticamente amortiguado: suave, sin rebote, independiente de los fps. */
class Muelle {
  constructor(x = 0, w = 10) { this.x = x; this.v = 0; this.w = w; }
  /** Solución exacta del muelle críticamente amortiguado: estable con cualquier dt (fps bajos en PC débil). */
  paso(obj, dt) {
    const w = this.w, c1 = this.x - obj, c2 = this.v + w * c1, e = Math.exp(-w * dt);
    this.x = obj + (c1 + c2 * dt) * e;
    this.v = (c2 - w * (c1 + c2 * dt)) * e;
    return this.x;
  }
}

/** Ruido suave de baja frecuencia: suma de senos con frecuencias inconmensurables y fases con semilla. */
class Ruido {
  constructor(r) { this.f = [0.071, 0.137, 0.293].map((f) => f * (0.85 + 0.3 * r())); this.p = this.f.map(() => r() * Math.PI * 2); this.a = [0.55, 0.3, 0.15]; }
  en(t) { let s = 0; for (let i = 0; i < 3; i++) s += this.a[i] * Math.sin(2 * Math.PI * this.f[i] * t + this.p[i]); return s; }
}

export class MezcladorMovimiento {
  /**
   * @param {{seed?:number, intensidad?:number, biblioteca?:Record<string,object[]>, tablaBoca?:object}} [o]
   */
  constructor({ seed = 1, intensidad = 0.8, vivacidad = 1.8, biblioteca = BIBLIOTECA, tablaBoca = TABLA_BOCA } = {}) {
    this.r = rng(seed);
    this.intensidad = intensidad;
    // Vivacidad: escala de los micromovimientos de cabeza, respiración y golpes de habla. Con 1,0 (amplitudes de
    // la literatura, ~1°) la prueba del usuario se veía como «una foto que mueve los labios»: en un retrato 2D el
    // giro de 1° apenas se nota. 1,8 sigue dentro de los límites anatómicos (LIMITES_POSE).
    this.vivacidad = vivacidad;
    this.biblioteca = biblioteca;
    this.tablaBoca = tablaBoca;
    this.t = 0; // s
    this.perfil = null; this.variante = null; this.ultimaVariante = {};
    this.exprDesde = {}; this.exprHacia = {}; this.fundidoIni = 0; this.fundidoMs = 400;
    this.ruido = { yaw: new Ruido(this.r), pitch: new Ruido(this.r), roll: new Ruido(this.r), x: new Ruido(this.r), y: new Ruido(this.r) };
    this.cabeza = { yaw: new Muelle(0, 3.2), pitch: new Muelle(0, 3.2), roll: new Muelle(0, 2.6) };
    this.mirada = { x: new Muelle(0, 38), y: new Muelle(0, 38), obj: { x: 0, y: 0 }, prox: 0, lecturaPaso: 0 };
    this.parpadeo = { prox: 0.8 + this.r() * 2, ini: -1, dur: 0.32, doble: false, prof: 1 };
    this.gestos = []; // {nombre, ini, dur, peso}
    this.proxGesto = Infinity;
    this.respPeriodo = 4.2 + this.r() * 0.8; this.respFase = this.r() * 6.28;
    /** @type {null | {visemas:{v:string,start:number,end:number}[], t:number, palabras?:any[]}} */ this.habla = null;
    this.tiempoPalabra = -1; this.golpe = 0;
    /** @type {null|{expr:object, ini:number, fin:number, sube:number, baja:number, peso:number}} */ this.emocion = null;
    this.setPerfil('IDLE', 0);
  }

  /** Cambia de perfil de movimiento con fundido. Elige una variante distinta de la anterior (con semilla). */
  setPerfil(perfil, ahoraMs = this.t * 1000) {
    if (!PERFILES.includes(perfil)) throw new Error(`Perfil desconocido: ${perfil}`);
    if (perfil === this.perfil) return this.variante;
    const vs = this.biblioteca[perfil];
    let i = Math.floor(this.r() * vs.length);
    if (vs.length > 1 && vs[i].id === this.ultimaVariante[perfil]) i = (i + 1 + Math.floor(this.r() * (vs.length - 1))) % vs.length;
    const v = vs[i];
    this.exprDesde = this._exprActual(ahoraMs);
    this.exprHacia = { ...v.expr };
    this.fundidoIni = ahoraMs / 1000; this.fundidoMs = v.trans;
    this.perfil = perfil; this.variante = v; this.ultimaVariante[perfil] = v.id;
    this.mirada.prox = 0; // nueva fijación según el perfil
    if (v.gesto?.alEntrar) this.gesto(v.gesto.nombre, ahoraMs);
    this.proxGesto = v.gesto?.cada ? ahoraMs / 1000 + this._entre(v.gesto.cada) / 1000 : Infinity;
    return v;
  }

  /**
   * Emoción del turno: se suma a cualquier perfil (también a «Pensando» y «Hablando») durante `durMs`.
   * Solo nombres registrados en EMOCIONES; una nueva reemplaza a la anterior con fundido.
   */
  setEmocion(nombre, intensidad = 0.8, ahoraMs = this.t * 1000, durMs = 6000) {
    const e = EMOCIONES[nombre];
    if (!e) { if (this.emocion) this.emocion.fin = Math.min(this.emocion.fin, ahoraMs / 1000); return false; }
    const t = ahoraMs / 1000;
    this.emocion = { nombre, expr: e, ini: t, fin: t + durMs / 1000, sube: 0.35, baja: 0.9, peso: clamp(intensidad, 0, 1) };
    return true;
  }

  /** Prolonga la emoción actual (mientras sigue hablando del mismo tema). */
  prolongarEmocion(hastaMs) { if (this.emocion) this.emocion.fin = Math.max(this.emocion.fin, hastaMs / 1000); }

  _pesoEmocion(t) {
    const e = this.emocion; if (!e) return 0;
    if (t >= e.fin + e.baja) { this.emocion = null; return 0; }
    const sube = smooth((t - e.ini) / e.sube), baja = t <= e.fin ? 1 : 1 - smooth((t - e.fin) / e.baja);
    return sube * baja * e.peso;
  }

  /** Lanza un gesto registrado (reacciones validadas, nunca código). */
  gesto(nombre, ahoraMs = this.t * 1000, peso = 1) {
    const g = GESTOS[nombre];
    if (!g) return false;
    this.gestos.push({ nombre, ini: ahoraMs / 1000, dur: g.dur / 1000, peso: clamp(peso, 0, 1.2) });
    return true;
  }

  /**
   * Habla en curso: visemas del segmento que suena y su posición REAL en el audio (s).
   * @param {null|{visemas:{v:string,start:number,end:number}[], t:number, palabras?:{w:string,start:number,end:number}[]}} h
   */
  setHabla(h) { this.habla = h; }

  _entre([a, b]) { return a + (b - a) * this.r(); }

  _exprActual(ahoraMs) {
    const k = smooth((ahoraMs / 1000 - this.fundidoIni) / Math.max(0.001, this.fundidoMs / 1000));
    const out = {};
    for (const p of new Set([...Object.keys(this.exprDesde), ...Object.keys(this.exprHacia)])) out[p] = (this.exprDesde[p] || 0) * (1 - k) + (this.exprHacia[p] || 0) * k;
    return out;
  }

  /**
   * Avanza al instante `ahoraMs` y devuelve la pose para el renderer.
   * @param {number} ahoraMs reloj de animación (performance.now())
   */
  paso(ahoraMs) {
    const t = ahoraMs / 1000;
    const dt = clamp(t - this.t, 0, 0.1);
    this.t = t;
    const v = this.variante, I = this.intensidad;
    const pose = { ...POSE_NEUTRA };

    // 1) base: respiración
    pose.breath = 0.5 + 0.5 * Math.sin((2 * Math.PI * t) / this.respPeriodo + this.respFase);

    // 2) expresión del perfil con fundido smoothstep
    const ex = this._exprActual(ahoraMs);
    for (const [k, x] of Object.entries(ex)) if (k in pose) pose[k] += x * I;
    // 2b) emoción del turno (alegría, preocupación, sorpresa, interés): encima del perfil, sin que la tape el habla
    const pe = this._pesoEmocion(t), em = pe > 0 ? this.emocion.expr : null;
    if (em) for (const [k, x] of Object.entries(em)) if (k in pose) pose[k] += x * pe;
    let entrecerrar = Math.max(0, -((ex.eyeWide || 0) + (em ? (em.eyeWide || 0) * pe : 0))) * 0.6;

    // 3) mirada: fijaciones y sacadas (muelle rápido), modo según el perfil
    const m = this.mirada;
    if (t >= m.prox) {
      const g = v.gaze;
      if (g.mode === 'lectura') {
        // barrido de lectura: avanza a la derecha a pasos y vuelve al inicio de línea
        m.lecturaPaso = (m.lecturaPaso + 1) % 6;
        m.obj = { x: g.x - g.amp[0] + (2 * g.amp[0] * m.lecturaPaso) / 5, y: g.y + (this.r() - 0.5) * g.amp[1] };
      } else {
        const amp = g.mode === 'conversacion' && this.r() < 0.7 ? 0.25 : 1; // conversando, casi siempre a la cámara
        m.obj = { x: g.x + (this.r() * 2 - 1) * g.amp[0] * amp, y: g.y + (this.r() * 2 - 1) * g.amp[1] * amp };
      }
      const salto = Math.hypot(m.obj.x - m.x.x, m.obj.y - m.y.x);
      if (salto > 0.35 && this.r() < 0.35 && t > this.parpadeo.ini + 0.6) this._parpadear(t, false); // parpadeo asociado a sacada grande
      m.prox = t + this._entre(g.fix) / 1000;
    }
    pose.gazeX = m.x.paso(m.obj.x, dt);
    pose.gazeY = m.y.paso(m.obj.y, dt);

    // 4) parpadeo: intervalos aleatorios según la frecuencia del perfil (no periódicos)
    const pb = this.parpadeo;
    if (t >= pb.prox && t > pb.ini + pb.dur) this._parpadear(t, this.r() < 0.08);
    let blink = 0;
    if (pb.ini >= 0 && t - pb.ini < pb.dur) {
      const u = (t - pb.ini) / pb.dur; // cierre rápido (30 %), breve meseta, apertura más lenta
      blink = (u < 0.3 ? smooth(u / 0.3) : u < 0.42 ? 1 : 1 - smooth((u - 0.42) / 0.58)) * pb.prof;
    }
    pose.blinkL = pose.blinkR = clamp(Math.max(blink, entrecerrar), 0, 1);

    // 5) cabeza: pose base + micromovimiento + acompañar a la mirada + golpes de habla + gestos
    const h = v.head, vel = h.vel;
    const V = I * this.vivacidad;
    const objYaw = h.yaw + h.amp[0] * V * this.ruido.yaw.en(t * vel) + pose.gazeX * 2.2;
    const objPitch = h.pitch + h.amp[1] * V * this.ruido.pitch.en(t * vel) + pose.gazeY * 1.4 + 0.35 * this.vivacidad * (pose.breath - 0.5);
    const objRoll = h.roll + h.amp[2] * V * this.ruido.roll.en(t * vel);
    pose.headYaw = this.cabeza.yaw.paso(objYaw, dt);
    pose.headPitch = this.cabeza.pitch.paso(objPitch, dt);
    pose.headRoll = this.cabeza.roll.paso(objRoll, dt);
    pose.headX = 0.004 * V * this.ruido.x.en(t * 0.6);
    pose.headY = 0.004 * V * this.ruido.y.en(t * 0.6) + 0.0035 * this.vivacidad * (pose.breath - 0.5);

    // 6) labios: visemas en la posición real del audio; golpes de cabeza al inicio de palabras acentuadas
    let boca = null;
    if (this.habla?.visemas?.length) {
      boca = bocaEn(this.habla.visemas, this.habla.t, { tabla: this.tablaBoca, intensidad: 0.85 + 0.15 * I });
      const pal = this.habla.palabras || [];
      for (const w of pal) {
        if (w.start <= this.habla.t && this.habla.t - w.start < 0.05 && w.start !== this.tiempoPalabra && w.w.length >= 5) { this.tiempoPalabra = w.start; this.golpe = 1; break; }
      }
    }
    this.golpe = Math.max(0, this.golpe - dt * 3.2);
    const golpe = Math.sin(Math.PI * clamp(1 - this.golpe, 0, 1)) * (this.golpe > 0 ? 1 : 0);
    pose.headPitch += 0.9 * V * golpe;
    // las cejas acompañan el acento (más con preocupación o sorpresa); también suben un poco las externas
    const kCeja = 0.22 + (em && (em.browInnerUp || 0) > 0.3 ? 0.12 * pe : 0);
    pose.browInnerUp += kCeja * I * golpe; pose.browOuterUpL += 0.08 * I * golpe; pose.browOuterUpR += 0.08 * I * golpe;
    if (boca) Object.assign(pose, boca);

    // 7) gestos (reacciones y gestos del perfil), sumados con sus curvas
    if (t >= this.proxGesto && v.gesto?.cada) { this.gesto(v.gesto.nombre, ahoraMs, 0.8 + 0.4 * this.r()); this.proxGesto = t + this._entre(v.gesto.cada) / 1000; }
    this.gestos = this.gestos.filter((g) => t - g.ini < g.dur);
    for (const g of this.gestos) {
      const u = (t - g.ini) / g.dur;
      for (const [p, claves] of Object.entries(GESTOS[g.nombre].curvas)) pose[p] += curva(claves, u) * g.peso * I;
    }

    return this._limitar(pose);
  }

  _parpadear(t, doble) {
    const pb = this.parpadeo;
    pb.ini = t; pb.dur = (doble ? 0.55 : 0.26 + this.r() * 0.12);
    pb.prof = this.r() < 0.3 ? 0.55 + 0.3 * this.r() : 1; // ~1/3 de los parpadeos espontáneos son incompletos (M1, §9)
    const porMin = this.variante.blink.rate;
    // intervalos log-normales alrededor de la media del perfil (sin periodicidad)
    const media = 60 / porMin, z = Math.sqrt(-2 * Math.log(Math.max(1e-9, this.r()))) * Math.cos(2 * Math.PI * this.r());
    pb.prox = t + pb.dur + clamp(media * Math.exp(0.45 * z - 0.1), 0.6, media * 3.5);
  }

  /** Límites anatómicos. La boca: el cierre M/B/P manda sobre sonrisa y apertura (limitarBoca). */
  _limitar(p) {
    for (const [k, [a, b]] of Object.entries(LIMITES_POSE)) p[k] = clamp(p[k], a, b);
    // cejas: subir y fruncir a la vez se compensa
    p.eyeWide = Math.max(0, p.eyeWide);
    if (p.browDown > 0 && p.browInnerUp > 0) { const m = Math.min(p.browDown, p.browInnerUp); p.browDown -= m * 0.5; p.browInnerUp -= m * 0.5; }
    // con los labios cerrados no hay apertura de mandíbula visible
    const b = limitarBoca(p);
    Object.assign(p, b);
    p.blinkL = clamp(p.blinkL, 0, 1); p.blinkR = clamp(p.blinkR, 0, 1);
    return p;
  }
}
