// Interfaz de MicroPersona sobre el SDK (sdk/micropersona.js). Sin términos técnicos para la persona usuaria.
import { MicroPersona, MODOS_ENTREVISTA, PRESETS } from '../sdk/micropersona.js';

const $ = (id) => document.getElementById(id);
const vistas = ['inicio', 'preparacion', 'sala', 'fin', 'crear'];
const mostrar = (v) => { for (const x of vistas) $(`vista-${x}`).hidden = x !== v; window.scrollTo(0, 0); document.body.dataset.vista = v; };
const params = new URLSearchParams(location.search);

// ——— tema ———
const raiz = document.documentElement;
try { const t = localStorage.getItem('mp-tema'); if (t) raiz.dataset.tema = t; } catch {}
if (params.get('tema')) raiz.dataset.tema = params.get('tema');
$('cambiar-tema').onclick = () => {
  const oscuro = raiz.dataset.tema ? raiz.dataset.tema === 'oscuro' : matchMedia('(prefers-color-scheme: dark)').matches;
  raiz.dataset.tema = oscuro ? 'claro' : 'oscuro';
  try { localStorage.setItem('mp-tema', raiz.dataset.tema); } catch {}
};

// ——— avisos ———
let tToast;
function toast(msg, ms = 4200) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(tToast); tToast = setTimeout(() => (t.hidden = true), ms); }
let tAviso;
function aviso(msg, ms = 9000) { const a = $('aviso'); a.textContent = msg; a.hidden = false; clearTimeout(tAviso); tAviso = setTimeout(() => (a.hidden = true), ms); }

const mb = (b) => (b / 1048576).toLocaleString('es-PE', { maximumFractionDigits: 1, minimumFractionDigits: 1 });
const ETIQUETAS_MODO = MODOS_ENTREVISTA;

// Parámetros de prueba (no visibles en la interfaz): ?origen=local|remoto · ?debil=1 (perfil de PC débil: menos hilos)
// · ?spec=ngram-simple|ngram-mod (especulación del modelo local) · ?ahorro=1 (reconocimiento con menos memoria)
// · ?muletillas=0
const opcionesPrueba = {
  ...(params.get('origen') && { origenModelos: params.get('origen') }),
  ...(params.get('debil') && { pcDebil: params.get('debil') === '1' }),
  ...(params.get('muletillas') && { muletillas: params.get('muletillas') !== '0' }),
  ...(params.get('spec') && { llm: { speculative: params.get('spec') } }),
  ...(params.get('ahorro') === '1' && { escucha: { stt: { ahorroMemoria: true, opcionesSesion: { enableCpuMemArena: false, enableMemPattern: false, extra: { session: { disable_prepacking: '1' } } } } } }),
};
const mp = await MicroPersona.create({ backend: 'wasm', device: 'cpu', language: 'es', ...opcionesPrueba });
window.microPersona = mp; // para pruebas y depuración
let personajeActual = null;
let prepCtl = null;

// ——— inicio ———
async function pintarPersonajes() {
  const lista = await mp.listCharacters();
  const cont = $('lista-personajes');
  cont.textContent = '';
  for (const p of lista) {
    const b = document.createElement('button');
    b.className = 'personaje'; b.dataset.id = p.id;
    const img = document.createElement('img');
    img.alt = `Retrato sintético de ${p.nombre}`; img.loading = 'lazy';
    img.src = p.retratoUrl || URL.createObjectURL(p.retrato);
    const d = document.createElement('div'); d.className = 'datos';
    d.innerHTML = '<div class="nombre"></div><div class="prof"></div><span class="modo"></span>';
    d.querySelector('.nombre').textContent = p.nombre;
    d.querySelector('.prof').textContent = `${p.profesion} · ${p.edad} años`;
    d.querySelector('.modo').textContent = ETIQUETAS_MODO[p.modo] || 'Conversación libre';
    b.append(img, d);
    b.onclick = () => entrar(p.id, b.querySelector('img').src);
    if (!p.integrado) { // personajes guardados: se pueden borrar de este equipo (dos clics, sin diálogos nativos)
      const x = document.createElement('span'); x.className = 'borrar'; x.textContent = 'Eliminar'; x.setAttribute('role', 'button'); x.tabIndex = 0;
      x.onclick = async (e) => {
        e.stopPropagation();
        if (x.dataset.confirmar !== '1') { x.dataset.confirmar = '1'; x.textContent = '¿Eliminar de este equipo?'; setTimeout(() => { x.dataset.confirmar = ''; x.textContent = 'Eliminar'; }, 4000); return; }
        await mp.deleteCharacter(p.id); toast('Personaje eliminado de este equipo.'); pintarPersonajes();
      };
      d.append(x);
    }
    cont.append(b);
  }
}

async function entrar(fuente, retratoUrl) {
  mp.unlockAudio(); // dentro del clic: el navegador permite el audio
  mostrar('preparacion');
  $('pasos').textContent = '';
  $('prep-retrato').src = retratoUrl || '';
  prepCtl = new AbortController();
  try {
    const identidad = await mp.loadCharacter(fuente);
    personajeActual = identidad;
    $('prep-titulo').textContent = `Preparando la entrevista con ${identidad.name}`;
    if (!retratoUrl) $('prep-retrato').src = URL.createObjectURL(mp.personaje.retrato);
    await mp.mount($('lienzo'));
    await mp.prepare({ signal: prepCtl.signal });
    abrirSala(identidad);
    await mp.startInterview({ input: ['text'] });
  } catch (e) {
    if (prepCtl.signal.aborted) { mostrar('inicio'); return; }
    console.error(e);
    toast(`No se pudo preparar: ${e.message}`, 8000);
  }
}
$('cancelar-prep').onclick = () => { prepCtl?.abort(); mostrar('inicio'); };

const NOMBRES_FASE = { descarga: 'Descargando', carga: 'Cargando', calentamiento: 'Preparando', preparando: 'Preparando', listo: 'Listo' };
mp.on('progress', (lista) => {
  const ol = $('pasos');
  for (const r of lista) {
    let li = ol.querySelector(`[data-id="${r.id}"]`);
    if (!li) { li = document.createElement('li'); li.className = 'paso'; li.dataset.id = r.id; li.innerHTML = '<span class="n"></span><span class="d"></span><progress max="1" value="0" hidden></progress>'; ol.append(li); }
    li.querySelector('.n').textContent = r.nombre;
    li.className = `paso ${r.estado}`;
    let d = r.estado === 'pendiente' ? 'En espera' : r.estado === 'error' ? 'No se pudo cargar' : r.estado === 'cancelado' ? 'Cancelado' : NOMBRES_FASE[r.fase] || (r.estado === 'listo' ? 'Listo' : 'Cargando');
    const pr = li.querySelector('progress');
    if (r.estado === 'cargando' && r.total > 0 && r.loaded != null && r.fase === 'descarga') {
      pr.hidden = false; pr.value = Math.min(1, r.loaded / r.total);
      d = `${mb(r.loaded)} de ${mb(r.total)} MB`;
    } else pr.hidden = true;
    if (r.fromCache && r.estado !== 'pendiente') d += ' · ya estaba guardado';
    li.querySelector('.d').textContent = d;
  }
});

// ——— sala ———
function abrirSala(identidad) {
  $('sala-nombre').textContent = [identidad.name, identidad.surname].filter(Boolean).join(' ');
  $('sala-profesion').textContent = `${identidad.profession} · ${identidad.age} años · ${ETIQUETAS_MODO[identidad.interview?.mode] || 'Conversación libre'}`;
  $('historial').textContent = ''; $('subtitulos').textContent = ''; $('parcial').textContent = '';
  mostrar('sala');
  $('texto').focus();
}

const TIPO_ESTADO = { LISTENING: 'escucha', LISTENING_NOD: 'escucha', INTERRUPTED: 'escucha', THINKING: 'piensa', ANALYZING: 'piensa', UNDERSTANDING: 'piensa', SPEAKING: 'habla', PAUSING: 'habla' };
const RESPONDIENDO = new Set(['THINKING', 'UNDERSTANDING', 'SPEAKING', 'PAUSING']);
mp.on('state:changed', (d) => {
  $('estado-texto').textContent = d.indicador;
  $('estado').dataset.tipo = TIPO_ESTADO[d.a] || '';
  $('interrumpir').disabled = !RESPONDIENDO.has(d.a);
});
mp.on('provider:changed', (d) => { $('proveedor').textContent = d.etiqueta; if (d.motivo) aviso(d.motivo); });
mp.on('notice', (d) => aviso(d.mensaje));
mp.on('error', (d) => toast(d.mensaje, 7000));

function burbuja(rol, texto, clase = '') {
  const li = document.createElement('li'); li.className = `${rol} ${clase}`; li.textContent = texto;
  $('historial').append(li); li.scrollIntoView({ block: 'end' });
  return li;
}
const burbujas = new Map();
mp.on('message:user', (d) => { burbuja('user', d.texto); $('parcial').textContent = ''; });
mp.on('response:sentence', (d) => {
  let li = burbujas.get(d.turnId);
  if (!li) { li = burbuja('assistant', ''); burbujas.set(d.turnId, li); }
  li.textContent = (li.textContent ? li.textContent + ' ' : '') + d.texto;
  li.scrollIntoView({ block: 'end' });
});
mp.on('speech:end', (d) => { const li = burbujas.get(d.turnId); if (li && d.interrumpido) li.classList.add('interrumpido'); });

// subtítulos con la palabra en curso resaltada (tiempos reales de la voz)
let sub = null;
mp.on('subtitle', (d) => { sub = d; pintarSub(); });
function pintarSub() {
  const el = $('subtitulos');
  if (!sub) { el.textContent = ''; return; }
  const t = (performance.now() - sub.inicioPerf) / 1000;
  const pal = sub.palabras || [];
  let k = 0; while (k < pal.length && pal[k].start <= t) k++;
  const palabras = sub.texto.split(/\s+/);
  const n = pal.length ? Math.round((k / pal.length) * palabras.length) : palabras.length;
  el.innerHTML = '';
  const ya = document.createElement('span'); ya.className = 'ya'; ya.textContent = palabras.slice(0, n).join(' ');
  const aun = document.createElement('span'); aun.className = 'aun'; aun.textContent = (n ? ' ' : '') + palabras.slice(n).join(' ');
  el.append(ya, aun);
  if (t < (sub.duracion || 0) + 0.3) requestAnimationFrame(pintarSub);
}

mp.on('transcript:partial', (d) => { $('parcial').textContent = d.texto ? `«${d.texto}»` : ''; });
mp.on('transcript:final', () => { $('parcial').textContent = ''; });
mp.on('microphone:state', (d) => {
  $('mic-activo').hidden = !d.activo;
  $('microfono').setAttribute('aria-pressed', String(!!d.activo));
  $('microfono').querySelector('span:last-child').textContent = d.activo ? 'Silenciar' : 'Hablar';
});
mp.on('interrupted', () => { $('subtitulos').textContent = ''; sub = null; });

$('formulario').onsubmit = (e) => {
  e.preventDefault();
  const t = $('texto').value.trim();
  if (!t) return;
  mp.unlockAudio();
  $('texto').value = '';
  mp.send(t);
};
$('texto').addEventListener('input', () => mp.typing());
$('texto').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('formulario').requestSubmit(); } });
$('interrumpir').onclick = () => mp.interrupt();
$('volumen').oninput = (e) => { mp.volume = Number(e.target.value); };
$('plegar-panel').onclick = () => $('vista-sala').classList.toggle('sin-panel');
$('pantalla-completa').onclick = () => { const m = $('marco'); if (document.fullscreenElement) document.exitFullscreen(); else m.requestFullscreen?.(); };

let micActivo = false;
$('microfono').onclick = async () => {
  mp.unlockAudio();
  if (micActivo) { mp.stopMicrophone(); micActivo = false; return; }
  const b = $('microfono'); b.disabled = true;
  aviso('Preparando el reconocimiento de voz. La primera vez se descarga (unos 50 MB).', 60000);
  try { await mp.startMicrophone(); micActivo = true; $('aviso').hidden = true; }
  catch (e) { aviso(e.name === 'NotAllowedError' ? 'No hay permiso para usar el micrófono. Puedes seguir escribiendo.' : `No se pudo activar el micrófono: ${e.message}`); }
  finally { b.disabled = false; }
};

// ——— fin ———
$('finalizar').onclick = async () => {
  await mp.end(); micActivo = false;
  mostrar('fin');
  $('medidas').textContent = JSON.stringify(mp.metrics(), null, 2);
  const ev = $('evaluacion'); ev.textContent = '';
  if (personajeActual?.interview?.rubric && mp.history().some((t) => t.rol === 'user')) {
    const p = document.createElement('p'); p.className = 'sutil'; p.textContent = 'Evaluando con la rúbrica, solo con lo que se dijo en la entrevista…'; ev.append(p);
    try {
      const r = await mp.evaluate();
      p.textContent = r.aviso;
      for (const c of r.criterios) {
        const d = document.createElement('div'); d.className = 'criterio';
        d.innerHTML = '<div class="cab"><span></span><span></span></div><p class="sutil"></p>';
        d.querySelector('.cab span:first-child').textContent = c.nombre;
        d.querySelector('.cab span:last-child').textContent = c.puntos != null ? `${c.puntos} / ${r.escala}` : 'Sin puntuación';
        d.querySelector('p').textContent = c.comentario || '';
        if (c.evidencia) { const q = document.createElement('blockquote'); q.textContent = `«${c.evidencia}»${c.estado === 'evidencia-elegida-por-el-sistema' ? ' (respuesta elegida por el sistema; la cita del modelo no estaba en lo que dijiste)' : ''}`; d.append(q); }
        ev.append(d);
      }
    } catch (e) { p.textContent = `No se pudo evaluar: ${e.message}`; }
  }
};
function descargar(blob, nombre) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = nombre; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }
$('exportar-entrevista').onclick = () => descargar(new Blob([mp.exportInterview()], { type: 'text/markdown' }), `entrevista-${personajeActual.id}.md`);
$('exportar-persona').onclick = async () => descargar(await mp.exportCharacter(), `${personajeActual.id}.persona`);
$('borrar-historial').onclick = async () => { await mp.clearHistory(); toast('Conversación borrada de este equipo.'); };
$('volver').onclick = () => location.reload(); // libera modelos y memoria: la pestaña vuelve a su base
$('ir-inicio').onclick = () => { if (document.body.dataset.vista === 'inicio') return; location.href = location.pathname; };

// ——— importar ———
$('importar-persona').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try { await mp.loadCharacter(f); await mp.saveCharacter(); toast('Personaje importado.'); await pintarPersonajes(); }
  catch (err) { toast(`No se pudo importar: ${err.message}`, 8000); }
  e.target.value = '';
};

// ——— crear ———
const selModo = $('c-modo');
for (const [k, v] of Object.entries(MODOS_ENTREVISTA)) selModo.append(new Option(v, k));
let retratoNuevo = null, genCtl = null;
$('crear-personaje').onclick = () => { mostrar('crear'); $('c-semilla').value = crypto.getRandomValues(new Uint32Array(1))[0]; };
$('c-cancelar').onclick = () => { genCtl?.abort(); mostrar('inicio'); };
$('c-azar').onclick = () => { $('c-semilla').value = crypto.getRandomValues(new Uint32Array(1))[0]; };
$('c-generar').onclick = async () => {
  const b = $('c-generar'); b.disabled = true; genCtl = new AbortController();
  const est = $('c-gen-estado');
  try {
    retratoNuevo = await mp.generatePortrait({ seed: Number($('c-semilla').value) >>> 0, signal: genCtl.signal, onProgress: (p) => { if (p?.total) est.textContent = `Descargando el generador: ${mb(p.loaded || 0)} de ${mb(p.total)} MB`; else if (p?.fase) est.textContent = 'Generando el rostro…'; } });
    $('crear-img').src = URL.createObjectURL(retratoNuevo.retrato); $('crear-img-vacio').hidden = true;
    est.textContent = 'Retrato listo. Si no te convence, prueba otra semilla.';
    $('c-guardar').disabled = false;
  } catch (e) { est.textContent = `No se pudo generar: ${e.message}`; }
  finally { b.disabled = false; }
};
$('form-crear').onsubmit = async (e) => {
  e.preventDefault();
  $('c-error').textContent = '';
  if (!retratoNuevo) { $('c-error').textContent = 'Genera primero un retrato.'; return; }
  const campos = {
    name: $('c-nombre').value, surname: $('c-apellidos').value, age: Number($('c-edad').value), profession: $('c-profesion').value,
    biography: $('c-bio').value, knowledge: $('c-saberes').value.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 12),
    personality: { formality: +$('c-formalidad').value, friendliness: +$('c-amabilidad').value, humor: +$('c-humor').value, verbosity: +$('c-extension').value },
    voice: { voiceId: $('c-voz').value, speed: +$('c-velocidad').value },
    interview: { mode: selModo.value, role: $('c-rol').value, topic: $('c-tema').value },
  };
  try {
    const identidad = await mp.createCharacter(campos, retratoNuevo);
    entrar(identidad.id, $('crear-img').src);
  } catch (err) { $('c-error').textContent = err.errores ? `Revisa los datos: ${err.errores.join('; ')}` : err.message; }
};

// ——— ajustes de IA externa ———
const selPreset = $('a-preset');
for (const [k, v] of Object.entries(PRESETS)) selPreset.append(new Option(v.nombre, k));
function aplicarPreset() { const p = PRESETS[selPreset.value]; $('a-url').value = p.baseUrl; $('a-modelo').value = p.modelo; }
selPreset.onchange = aplicarPreset;
$('abrir-ajustes').onclick = async () => {
  const c = await mp.externalAI();
  $('a-activa').checked = !!c.activa; selPreset.value = c.preset || 'deepseek';
  $('a-url').value = c.baseUrl || PRESETS[selPreset.value].baseUrl; $('a-modelo').value = c.modelo || PRESETS[selPreset.value].modelo;
  $('a-clave').value = ''; $('a-clave').placeholder = c.tieneClave ? 'Clave guardada (escribe otra para cambiarla)' : 'Se guarda solo en este equipo';
  $('a-resultado').textContent = '';
  $('ajustes').showModal();
};
const leerAjustes = () => ({ activa: $('a-activa').checked, preset: selPreset.value, nombre: PRESETS[selPreset.value].nombre, baseUrl: $('a-url').value.trim(), modelo: $('a-modelo').value.trim(), clave: $('a-clave').value });
$('a-probar').onclick = async () => { $('a-resultado').textContent = 'Probando…'; const r = await mp.testExternalAI(leerAjustes()); $('a-resultado').textContent = r.detail; };
$('a-guardar').onclick = async () => {
  $('a-resultado').textContent = 'Guardando…';
  const r = await mp.configureExternalAI(leerAjustes());
  $('a-clave').value = '';
  $('a-resultado').textContent = r.motivo || `Ahora responde: ${r.etiqueta}.`;
  $('proveedor').textContent = r.etiqueta;
};
$('a-olvidar').onclick = async () => { const r = await mp.forgetExternalAI(); $('a-activa').checked = false; $('a-resultado').textContent = 'Configuración borrada de este equipo.'; $('proveedor').textContent = r.etiqueta; };
$('a-cerrar').onclick = () => $('ajustes').close();

// ——— arranque ———
mostrar('inicio');
await pintarPersonajes();
document.body.dataset.listo = '1';
if (params.get('personaje')) entrar(params.get('personaje'));
