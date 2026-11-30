// Worker del VAD: Silero v5 (ONNX Runtime Web, 1 hilo) + máquina de estados (speech/vad/detector.js).
// Recibe las tramas de 512 muestras a 16 kHz directamente del AudioWorklet por un MessagePort.
//
// Entrada (postMessage):
//   {tipo:'cargar', ortUrl, wasmPaths, modeloUrl, config, modo}
//   {tipo:'puerto', puerto}                      MessagePort con las tramas del worklet
//   {tipo:'config', config} · {tipo:'modo', modo} · {tipo:'avatar', hablando} · {tipo:'semiduplex', activo}
//   {tipo:'pulsar', activo} · {tipo:'instantanea', turnoId} · {tipo:'cancelar'} · {tipo:'reiniciar'}
//   {tipo:'medir', activo}                       guarda el RMS por trama (solo para benchmarks)
//   {tipo:'liberar'}
// Salida: {tipo:'progreso', fase, loaded, total, fromCache} · {tipo:'listo', ms, bytes}
//   {tipo:'voz-inicio'|'voz-fin'|'descartado', …evento, tAbs, reloj} · {tipo:'instantanea', turnoId, audio}
//   {tipo:'error', mensaje} · {tipo:'traza', rms:Float32Array, reloj}
//   tAbs = performance.timeOrigin + performance.now() del worker (ms de época): comparable entre hilos.
//   reloj = ms de época en que se capturó la muestra 0 (estimado: mínimo de llegada − duración acumulada).
import { DetectorVoz } from '../speech/vad/detector.js';
import { Silero } from '../speech/vad/silero.js';
import { descargar } from '../speech/stt/descarga.js';

/** @type {Silero|null} */ let silero = null;
/** @type {DetectorVoz|null} */ let det = null;
let puerto = null;
const cola = [];
let procesando = false;
let reloj = Infinity;          // ms de época de la muestra 0
let ultimaMuestra = 0;
let medir = false, trazaRms = [];

const ahoraAbs = () => performance.timeOrigin + performance.now();

function enviar(ev) {
  const extra = { tAbs: ahoraAbs(), reloj };
  if (ev.tipo === 'voz-fin') postMessage({ ...ev, ...extra }, [ev.audio.buffer]);
  else postMessage({ ...ev, ...extra });
}

async function bucle() {
  if (procesando) return;
  procesando = true;
  try {
    while (cola.length) {
      const { muestra, datos } = cola.shift();
      if (!det || !silero) continue;
      const p = await silero.prob(datos);
      if (medir) { let s = 0; for (let i = 0; i < datos.length; i++) s += datos[i] * datos[i]; trazaRms.push(Math.sqrt(s / datos.length), p); }
      for (const ev of det.procesar(p, datos, muestra)) enviar(ev);
    }
  } catch (err) {
    postMessage({ tipo: 'error', mensaje: `Detector de voz: ${err.message || err}` });
  } finally { procesando = false; }
}

self.onmessage = async (e) => {
  const d = e.data || {};
  try {
    switch (d.tipo) {
      case 'cargar': {
        const t0 = performance.now();
        const ort = await import(d.ortUrl);
        ort.env.wasm.wasmPaths = d.wasmPaths;
        ort.env.wasm.numThreads = 1;          // Silero es diminuto: un hilo basta y no compite con el STT
        const bytes = await descargar(d.modeloUrl, { fase: 'vad', onProgress: (p) => postMessage({ tipo: 'progreso', ...p }) });
        silero = await Silero.crear(ort, bytes);
        det = new DetectorVoz(d.config || {});
        if (d.modo) det.setModo(d.modo);
        postMessage({ tipo: 'listo', ms: Math.round(performance.now() - t0), bytes: bytes.byteLength });
        break;
      }
      case 'puerto':
        puerto = d.puerto;
        reloj = Infinity;
        puerto.onmessage = (ev) => {
          const m = ev.data;
          if (!m || m.tipo !== 'trama') return;
          const llegada = ahoraAbs();
          ultimaMuestra = m.muestra + m.datos.length;
          reloj = Math.min(reloj, llegada - (ultimaMuestra / 16));
          cola.push(m);
          bucle();
        };
        break;
      case 'config': det?.configurar(d.config || {}); break;
      case 'modo': det?.setModo(d.modo); break;
      case 'avatar': for (const ev of det?.setAvatar(d.hablando, ultimaMuestra) || []) enviar(ev); break;
      case 'semiduplex': det?.setSemiduplex(d.activo); break;
      case 'pulsar': for (const ev of det?.pulsar(d.activo, ultimaMuestra) || []) enviar(ev); break;
      case 'instantanea': {
        const audio = det && det.turnoId === d.turnoId ? det.instantanea() : null;
        const silencioMs = det ? Math.round(det.silTramas * det.tramaMs) : 0;   // silencio al final: quizá termina el turno
        if (audio) postMessage({ tipo: 'instantanea', turnoId: d.turnoId, audio, silencioMs }, [audio.buffer]);
        else postMessage({ tipo: 'instantanea', turnoId: d.turnoId, audio: null, silencioMs });
        break;
      }
      case 'cancelar': det?.cancelar(); break;
      case 'reiniciar':
        cola.length = 0; det?.reiniciar(); silero?.reiniciar(); reloj = Infinity; ultimaMuestra = 0; trazaRms = [];
        if (puerto) { puerto.onmessage = null; puerto.close?.(); puerto = null; }
        break;
      case 'medir':
        medir = !!d.activo;
        if (!medir) { postMessage({ tipo: 'traza', rmsProb: Float32Array.from(trazaRms), reloj }); trazaRms = []; }
        break;
      case 'liberar':
        cola.length = 0;
        if (puerto) { puerto.onmessage = null; puerto = null; }
        await silero?.liberar(); silero = null; det = null;
        postMessage({ tipo: 'liberado' });
        break;
    }
  } catch (err) {
    postMessage({ tipo: 'error', mensaje: err?.message || String(err), fase: d.tipo });
  }
};
