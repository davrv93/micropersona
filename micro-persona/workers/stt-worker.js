// Worker de STT (Whisper local). Una transcripción a la vez, en orden de llegada.
//
// Entrada:
//   {tipo:'cargar', modelo:{id, motor, ...}, urls:[…], hilos, vendor:{ortUrl, wasmPaths, shoutUrl, transformersUrl},
//      host, plantilla, total}
//   {tipo:'transcribir', id, turnoId, clase:'parcial'|'final', audio:Float32Array}
//   {tipo:'cancelar', turnoId?}   quita de la cola y, si se puede, corta la que está en curso (solo whisper.cpp)
//   {tipo:'liberar'}
// Salida:
//   {tipo:'progreso', fase:'stt', loaded, total, fromCache} · {tipo:'listo', ms, bytes, motor}
//   {tipo:'resultado', id, turnoId, clase, texto|null, ms, esperaMs, audioSeg} (texto null = cancelado)
//   {tipo:'error', mensaje, id?}
import { descargar } from '../speech/stt/descarga.js';

let motor = null;
const cola = [];
let enCurso = null;

async function bucle() {
  if (enCurso || !motor) return;
  while (cola.length) {
    const job = cola.shift();
    enCurso = job;
    const t0 = performance.now();
    try {
      const texto = await motor.transcribir(job.audio);
      postMessage({ tipo: 'resultado', id: job.id, turnoId: job.turnoId, clase: job.clase, texto: job.cancelado ? null : texto,
        ms: Math.round(performance.now() - t0), esperaMs: Math.round(t0 - job.llegada), audioSeg: +(job.audio.length / 16000).toFixed(3) });
    } catch (err) {
      postMessage({ tipo: 'error', id: job.id, turnoId: job.turnoId, clase: job.clase, mensaje: `Transcripción: ${err?.message || err}` });
    }
    enCurso = null;
  }
}

self.onmessage = async (e) => {
  const d = e.data || {};
  try {
    switch (d.tipo) {
      case 'cargar': {
        const t0 = performance.now();
        const vistos = new Map();
        let todosCache = true;
        const informar = () => {
          let loaded = 0; for (const v of vistos.values()) loaded += v;
          postMessage({ tipo: 'progreso', fase: 'stt', loaded, total: Math.max(d.total || 0, loaded), fromCache: todosCache });
        };
        const cargar = (url) => descargar(url, { fase: 'stt', onProgress: (p) => { vistos.set(url, p.loaded); if (!p.fromCache) todosCache = false; informar(); } });
        if (d.modelo.motor === 'whisper-cpp') {
          const { WhisperCpp } = await import('../speech/stt/whisper-cpp.js');
          const buf = await cargar(d.urls[0]);
          motor = await WhisperCpp.crear({ shoutUrl: d.vendor.shoutUrl, modelo: buf, hilos: d.hilos, idioma: 'es' });
        } else if (d.modelo.motor === 'whisper-ort') {
          const { WhisperOrt } = await import('../speech/stt/whisper-ort.js');
          motor = await WhisperOrt.crear({
            transformersUrl: d.vendor.transformersUrl, ortUrl: d.vendor.ortUrl, wasmPaths: d.vendor.wasmPaths,
            host: d.host, plantilla: d.plantilla, repo: d.modelo.repo, revision: d.modelo.revision, dtype: d.modelo.dtype,
            hilos: d.hilos, idioma: 'spanish', cargar, opcionesSesion: d.opcionesSesion, reemplazos: d.reemplazos || [],
          });
        } else throw new Error(`Motor de STT desconocido: ${d.modelo.motor}`);
        let bytes = 0; for (const v of vistos.values()) bytes += v;
        postMessage({ tipo: 'listo', ms: Math.round(performance.now() - t0), bytes, motor: d.modelo.motor, fromCache: todosCache });
        break;
      }
      case 'transcribir':
        if (!motor) { postMessage({ tipo: 'error', id: d.id, turnoId: d.turnoId, clase: d.clase, mensaje: 'El reconocimiento de voz no está cargado.' }); break; }
        cola.push({ id: d.id, turnoId: d.turnoId, clase: d.clase, audio: d.audio, llegada: performance.now() });
        bucle();
        break;
      case 'cancelar': {
        for (let i = cola.length - 1; i >= 0; i--) {
          if (d.turnoId == null || cola[i].turnoId === d.turnoId) {
            const j = cola.splice(i, 1)[0];
            postMessage({ tipo: 'resultado', id: j.id, turnoId: j.turnoId, clase: j.clase, texto: null, ms: 0, esperaMs: 0, audioSeg: 0 });
          }
        }
        if (enCurso && (d.turnoId == null || enCurso.turnoId === d.turnoId) && (d.clase == null || enCurso.clase === d.clase)) {
          enCurso.cancelado = true;
          motor?.cancelar?.();
        }
        break;
      }
      case 'diagnostico':   // mensajes internos del motor (whisper.cpp imprime modelo, SIMD, tiempos)
        postMessage({ tipo: 'diagnostico', avisos: motor?.avisos?.splice(0) || [] });
        break;
      case 'liberar':
        cola.length = 0;
        await motor?.liberar?.(); motor = null;
        postMessage({ tipo: 'liberado' });
        break;
    }
  } catch (err) {
    postMessage({ tipo: 'error', mensaje: err?.message || String(err), fase: d.tipo });
  }
};
