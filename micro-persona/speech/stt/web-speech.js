// Adaptador opcional de la Web Speech API (SpeechRecognition). APAGADO por defecto.
// Ojo: en Chrome y Edge el reconocimiento lo hace un servicio remoto del navegador (el audio sale del equipo);
// por eso la interfaz debe mostrar AVISO cuando se use. Patrón tomado de la «Entrevista a Rosa» (web/app.js):
// reconocimiento continuo con resultados intermedios, reinicio al cortarse (con tope) y es-PE → es-419.

export const AVISO_WEB_SPEECH = 'Usa un servicio remoto del navegador: tu voz se envía fuera de este equipo para reconocerla.';

export class WebSpeechSTT {
  static disponible() { return typeof window !== 'undefined' && !!(window.SpeechRecognition || window.webkitSpeechRecognition); }

  /** @param {{idioma?:string, onTexto:(t:{texto:string, final:boolean})=>void, onError:(m:string)=>void}} o */
  constructor({ idioma = 'es-PE', onTexto, onError }) {
    this.idioma = idioma; this.onTexto = onTexto; this.onError = onError;
    this.reco = null; this.quiere = false; this.reinicios = [];
    this.finalAcum = ''; this.intermedio = ''; this.esperas = [];
  }

  iniciar() {
    const R = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!R) throw new Error('Este navegador no tiene reconocimiento de voz propio.');
    this.quiere = true;
    const r = new R();
    r.lang = this.idioma; r.continuous = true; r.interimResults = true; r.maxAlternatives = 1;
    r.onresult = (e) => {
      let inter = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const x = e.results[i][0]?.transcript || '';
        if (e.results[i].isFinal) { this.finalAcum += ' ' + x; this.onTexto?.({ texto: this.texto(), final: true }); this.avisarEsperas(); }
        else inter += ' ' + x;
      }
      this.intermedio = inter;
      if (inter.trim()) this.onTexto?.({ texto: this.texto(), final: false });
    };
    r.onerror = (e) => {
      if (e.error === 'language-not-supported' && this.idioma !== 'es-419') { this.idioma = 'es-419'; return; }
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      const m = { 'not-allowed': 'No hay permiso para el reconocimiento de voz del navegador.', network: 'El reconocimiento del navegador necesita internet.',
        'audio-capture': 'No se encuentra un micrófono.' }[e.error] || `Reconocimiento del navegador: ${e.error}`;
      if (e.error === 'not-allowed' || e.error === 'audio-capture') this.quiere = false;
      this.onError?.(m);
    };
    r.onend = () => {
      this.reco = null;
      if (!this.quiere) return;
      const t = Date.now(); this.reinicios = this.reinicios.filter((x) => t - x < 30000); this.reinicios.push(t);
      if (this.reinicios.length > 15) { this.quiere = false; this.onError?.('El reconocimiento del navegador se cortó varias veces.'); return; }
      setTimeout(() => { if (this.quiere) this.iniciar(); }, 250);
    };
    this.reco = r;
    r.start();
  }

  texto() { return (this.finalAcum + ' ' + this.intermedio).replace(/\s+/g, ' ').trim(); }

  /** Devuelve el texto del turno (espera hasta `esperaMs` un resultado final) y vacía el acumulado. */
  async tomar(esperaMs = 1200) {
    if (this.intermedio.trim()) await new Promise((res) => { const to = setTimeout(res, esperaMs); this.esperas.push(() => { clearTimeout(to); res(); }); });
    const t = this.texto();
    this.finalAcum = ''; this.intermedio = '';
    return t;
  }

  /** Descarta lo acumulado (turno cancelado o eco). */
  vaciar() { this.finalAcum = ''; this.intermedio = ''; }

  avisarEsperas() { const e = this.esperas; this.esperas = []; for (const f of e) f(); }

  detener() { this.quiere = false; try { this.reco?.abort(); } catch { /* ya */ } this.reco = null; this.vaciar(); this.avisarEsperas(); }
}
