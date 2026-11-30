// Segmentador de frases en streaming (§12): tokens del LLM → frases completas para la voz.
// No corta palabras, abreviaturas (Sr., Dra., EE. UU., p. ej.), decimales (3.5), iniciales (J. R.) ni puntos
// suspensivos a medias. La PRIMERA frase de cada turno puede salir como cláusula (en una coma, tras unas
// palabras) para que la voz empiece antes. Las frases demasiado largas se cortan en una coma o conjunción.
// Cada frase lleva el id de su turno: lo que llegue de un turno viejo se descarta aguas abajo.
//
//   const seg = new Segmentador({ turnId: 7 });
//   for (const tok of tokens) for (const f of seg.push(tok)) enviar(f);   // f = {turnId, idx, texto}
//   for (const f of seg.fin()) enviar(f);

const ABREV = new Set(['sr', 'sra', 'srta', 'dr', 'dra', 'lic', 'ing', 'arq', 'prof', 'profa', 'ud', 'uds', 'vd', 'vds', 'etc', 'p', 'ej', 'pág', 'pag', 'págs', 'núm', 'num', 'n', 'aprox', 'av', 'avda', 'dto', 'depto', 'tel', 'cía', 'cia', 'admón', 'gral', 'col', 'fig', 'vol', 'cap', 'art', 'ee', 'uu', 'a', 'm', 'vs', 'mín', 'máx', 'min', 'max', 'izq', 'der', 'st', 'mr', 'mrs', 'jr', 'inc', 'ltda', 'sac', 'cv', 'km', 'kg', 'cm', 'mm']);
const CONJ = /\s(y|pero|porque|aunque|así que|o sea|que|cuando|mientras|sin embargo)\s/gi;

export class Segmentador {
  /** @param {{turnId:any, primeraMinPalabras?:number, primeraCorteComa?:number, maxPalabras?:number}} o */
  constructor({ turnId, primeraMinPalabras = 4, primeraCorteComa = 7, maxPalabras = 30 }) {
    this.turnId = turnId; this.buf = ''; this.idx = 0; this.pend = '';
    this.primeraMin = primeraMinPalabras; this.primeraComa = primeraCorteComa; this.max = maxPalabras;
  }

  /** Añade texto y devuelve las frases que ya están completas. */
  push(texto) {
    this.buf += this._filtrar(texto, false);
    const out = [];
    for (;;) {
      const corte = this._buscarCorte();
      if (corte < 0) break;
      const f = this.buf.slice(0, corte).trim();
      this.buf = this.buf.slice(corte);
      if (f && /[\p{L}\p{N}]/u.test(f)) out.push({ turnId: this.turnId, idx: this.idx++, texto: f });
    }
    return out;
  }

  /** Fin del stream: lo que quede es la última frase. */
  fin() {
    this.buf += this._filtrar('', true);
    const out = [];
    for (;;) {
      const corte = this._buscarCorte(true);
      if (corte < 0 || corte >= this.buf.trimEnd().length) break;
      const f = this.buf.slice(0, corte).trim(); this.buf = this.buf.slice(corte);
      if (f && /[\p{L}\p{N}]/u.test(f)) out.push({ turnId: this.turnId, idx: this.idx++, texto: f });
    }
    const f = this.buf.trim(); this.buf = '';
    if (out.length) return f && /[\p{L}\p{N}]/u.test(f) ? [...out, { turnId: this.turnId, idx: this.idx++, texto: f }] : out;
    return f && /[\p{L}\p{N}]/u.test(f) ? [{ turnId: this.turnId, idx: this.idx++, texto: f }] : [];
  }

  /** Quita bloques <think>…</think> (modelos que razonan) aunque lleguen partidos entre tokens. */
  _filtrar(texto, final) {
    this.pend = (this.pend || '') + texto;
    for (;;) {
      const i = this.pend.indexOf('<think>'); if (i < 0) break;
      const j = this.pend.indexOf('</think>', i); if (j < 0) break;
      this.pend = this.pend.slice(0, i) + this.pend.slice(j + 8);
    }
    this.pend = this.pend.replace(/<\/think>/g, '');
    let libre;
    const i = this.pend.indexOf('<think>');
    if (i >= 0) { libre = this.pend.slice(0, i); this.pend = final ? '' : this.pend.slice(i); }
    else {
      const k = this.pend.lastIndexOf('<');
      if (!final && k >= 0 && '<think>'.startsWith(this.pend.slice(k))) { libre = this.pend.slice(0, k); this.pend = this.pend.slice(k); }
      else { libre = this.pend; this.pend = ''; }
    }
    return libre;
  }

  _palabras(s) { return (s.match(/[\p{L}\p{N}]+/gu) || []).length; }

  /** Índice donde cortar (fin de la frase, incluido) o −1 si aún no hay una frase completa. */
  _buscarCorte(final = false) {
    const b = this.buf;
    for (let i = 0; i < b.length; i++) {
      const ch = b[i];
      if (ch === '\n' && b[i + 1] === '\n') return i + 2;
      if (ch === '.' || ch === '!' || ch === '?' || ch === '…' || ch === ';') {
        // agrupar «?!», «...», comillas o paréntesis de cierre
        let j = i + 1;
        while (j < b.length && /[.!?…»"”')\]]/.test(b[j])) j++;
        if (j >= b.length) { if (final) return j; break; } // no sabemos aún qué sigue
        if (!/\s/.test(b[j])) continue; // «3.5», «www.x», «S.A.» sin espacio
        if (ch === '.') {
          const antes = b.slice(0, i);
          const m = /([\p{L}]+)$/u.exec(antes);
          const pal = m ? m[1].toLowerCase() : '';
          if (pal && ABREV.has(pal)) continue;                        // abreviatura
          if (m && m[1].length === 1 && /\p{Lu}/u.test(m[1])) continue; // inicial «J.»
          if (/\d$/.test(antes) && /^\s*\d/.test(b.slice(j))) continue; // «1. 000»
          if (/(^\s*|[:;.]\s*)\d{1,2}$/.test(antes)) continue;              // enumeración «…: 1. Comienza»
          if (/^\s+\p{Ll}/u.test(b.slice(j)) && pal.length <= 4) continue; // tras abreviatura rara sigue minúscula
        }
        if (ch === ';' && this._palabras(b.slice(0, i)) < 4) continue;
        return j;
      }
    }
    const n = this._palabras(b);
    // primera frase del turno: cláusula en una coma para empezar a hablar antes
    if (this.idx === 0 && n >= this.primeraComa) {
      const re = /[,:]\s/g; let m, ultimo = -1;
      while ((m = re.exec(b))) if (this._palabras(b.slice(0, m.index)) >= this.primeraMin) { ultimo = m.index + 1; break; }
      if (ultimo > 0) return ultimo;
    }
    // frase demasiado larga: cortar en la última coma o conjunción antes del máximo
    if (n > this.max) {
      let corte = -1; const re = /,\s/g; let m;
      while ((m = re.exec(b))) if (this._palabras(b.slice(0, m.index)) <= this.max) corte = m.index + 1;
      if (corte < 0) { CONJ.lastIndex = 0; while ((m = CONJ.exec(b))) if (this._palabras(b.slice(0, m.index)) <= this.max && this._palabras(b.slice(0, m.index)) >= 6) corte = m.index; }
      if (corte < 0) { // cortar tras la palabra número max (nunca a media palabra)
        const re2 = /[\p{L}\p{N}]+/gu; let k = 0;
        while ((m = re2.exec(b))) if (++k === this.max) { corte = m.index + m[0].length; break; }
      }
      if (corte > 0) return corte;
    }
    return -1;
  }
}
