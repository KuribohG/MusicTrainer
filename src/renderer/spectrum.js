// Note spectrum drawn over a piano keyboard: one bar per semitone, A0..C8.
// It follows the audio being played (so it shows the shifted pitch) and freezes
// when playback pauses, which leaves the notes of that moment on screen.

import { noteName } from './i18n.js';

const LOW = 21; // A0
const HIGH = 108; // C8
const NOTES = HIGH - LOW + 1;
const BLACK = [false, true, false, true, false, false, true, false, true, false, true, false];
const RANGE_DB = 54;
const MAX_LABELS = 6;

const isBlack = (midi) => BLACK[midi % 12];

export class PianoSpectrum {
  #canvas;
  #analyser;
  #palette;
  #onNote;
  #bins = new Float32Array(0);
  #table = [];
  #levels = new Float32Array(NOTES);
  #topDb = -60;
  #lastUpdate = 0;
  #dirty = true;
  #hover = -1;
  #dpr = 1;
  #width = 0;
  #height = 0;
  /** white-key index of each note (black keys: index of the white key to their right) */
  #whiteIndex = [];
  #whiteCount = 0;

  constructor({ canvas, analyser, sampleRate, palette, onNote }) {
    this.#canvas = canvas;
    this.#analyser = analyser;
    this.#palette = palette;
    this.#onNote = onNote;
    this.#bins = new Float32Array(analyser.frequencyBinCount);

    // FFT bin span covering +-50 cents around each note
    const binHz = sampleRate / analyser.fftSize;
    let white = 0;
    for (let midi = LOW; midi <= HIGH; midi++) {
      const f = 440 * 2 ** ((midi - 69) / 12);
      this.#table.push({
        centre: f / binHz,
        lo: Math.ceil((f * 2 ** (-1 / 24)) / binHz),
        hi: Math.floor((f * 2 ** (1 / 24)) / binHz),
      });
      this.#whiteIndex.push(white);
      if (!isBlack(midi)) white++;
    }
    this.#whiteCount = white;

    new ResizeObserver(() => this.#resize()).observe(canvas);
    canvas.addEventListener('pointermove', (e) => {
      const hover = this.#noteAt(e);
      if (hover !== this.#hover) {
        this.#hover = hover;
        this.#dirty = true;
      }
    });
    canvas.addEventListener('pointerleave', () => {
      this.#hover = -1;
      this.#dirty = true;
    });
    canvas.addEventListener('pointerdown', (e) => {
      const midi = this.#noteAt(e);
      if (e.button === 0 && midi >= 0) this.#onNote(midi);
    });
  }

  invalidate() {
    this.#dirty = true;
  }

  clear() {
    this.#levels.fill(0);
    this.#topDb = -60;
    this.#dirty = true;
  }

  frame(playing) {
    if ((window.devicePixelRatio || 1) !== this.#dpr) this.#resize();
    const now = performance.now();
    if (playing && now - this.#lastUpdate >= 33) {
      this.#lastUpdate = now;
      this.#measure();
      this.#dirty = true;
    }
    if (this.#dirty && this.#width) {
      this.#dirty = false;
      this.#draw();
    }
  }

  // ---- analysis ------------------------------------------------------------

  #measure() {
    const bins = this.#bins;
    this.#analyser.getFloatFrequencyData(bins);
    const db = new Float32Array(NOTES);
    let max = -Infinity;
    for (let n = 0; n < NOTES; n++) {
      const { centre, lo, hi } = this.#table[n];
      let v;
      if (hi >= lo) {
        v = -Infinity;
        for (let i = lo; i <= hi; i++) if (bins[i] > v) v = bins[i];
      } else {
        // band narrower than one bin (lowest octaves): interpolate
        const i = Math.floor(centre);
        const frac = centre - i;
        v = bins[i] * (1 - frac) + bins[i + 1] * frac;
      }
      db[n] = v;
      if (v > max) max = v;
    }
    // Auto-range: the top follows the loudest note and falls back slowly.
    this.#topDb = Math.max(max, this.#topDb - 0.25, -70);
    const floor = this.#topDb - RANGE_DB;
    for (let n = 0; n < NOTES; n++) {
      const level = Math.min(1, Math.max(0, (db[n] - floor) / RANGE_DB));
      this.#levels[n] += (level - this.#levels[n]) * 0.6;
    }
  }

  /** Indices of the strongest local maxima, strongest first. */
  #peaks() {
    const lv = this.#levels;
    const found = [];
    for (let n = 0; n < NOTES; n++) {
      const v = lv[n];
      if (v < 0.5) continue;
      if (v >= (lv[n - 1] ?? 0) && v > (lv[n + 1] ?? 0)) found.push(n);
    }
    return found.sort((a, b) => lv[b] - lv[a]).slice(0, MAX_LABELS);
  }

  // ---- geometry ------------------------------------------------------------

  #resize() {
    const r = this.#canvas.getBoundingClientRect();
    this.#dpr = window.devicePixelRatio || 1;
    this.#width = r.width;
    this.#height = r.height;
    this.#canvas.width = Math.max(1, Math.round(r.width * this.#dpr));
    this.#canvas.height = Math.max(1, Math.round(r.height * this.#dpr));
    this.#dirty = true;
  }

  #layout() {
    const whiteW = this.#width / this.#whiteCount;
    const keysH = Math.min(46, this.#height * 0.36);
    return { whiteW, keysH, keysTop: this.#height - keysH, blackW: whiteW * 0.6, blackH: keysH * 0.62 };
  }

  /** Horizontal centre of a note's key (and of its bar). */
  #centre(n, whiteW) {
    const w = this.#whiteIndex[n];
    return isBlack(n + LOW) ? w * whiteW : (w + 0.5) * whiteW;
  }

  #noteAt(e) {
    const r = this.#canvas.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const { whiteW, keysTop, blackW, blackH } = this.#layout();
    if (y >= keysTop) {
      // black keys lie on top of the white ones
      if (y < keysTop + blackH) {
        for (let n = 0; n < NOTES; n++) {
          if (isBlack(n + LOW) && Math.abs(x - this.#centre(n, whiteW)) <= blackW / 2) return n + LOW;
        }
      }
      const white = Math.floor(x / whiteW);
      for (let n = 0; n < NOTES; n++) {
        if (!isBlack(n + LOW) && this.#whiteIndex[n] === white) return n + LOW;
      }
      return -1;
    }
    // above the keyboard: the nearest bar
    let best = -1;
    let bestDist = Infinity;
    for (let n = 0; n < NOTES; n++) {
      const dist = Math.abs(x - this.#centre(n, whiteW));
      if (dist < bestDist) {
        best = n;
        bestDist = dist;
      }
    }
    return best + LOW;
  }

  // ---- drawing -------------------------------------------------------------

  #draw() {
    const ctx = this.#canvas.getContext('2d');
    const d = this.#dpr;
    const p = this.#palette();
    const W = this.#canvas.width;
    const H = this.#canvas.height;
    const { whiteW, keysH, keysTop, blackW, blackH } = this.#layout();
    const labelRoom = 18;
    const barsH = keysTop - labelRoom;
    const peaks = this.#peaks();
    const peakSet = new Set(peaks);
    const hover = this.#hover - LOW;

    ctx.clearRect(0, 0, W, H);

    // bars
    const barW = Math.max(1, whiteW * 0.34);
    for (let n = 0; n < NOTES; n++) {
      const v = this.#levels[n];
      if (v < 0.02) continue;
      const h = v * barsH;
      ctx.fillStyle = peakSet.has(n) ? p.red : p.wave;
      ctx.fillRect((this.#centre(n, whiteW) - barW / 2) * d, (keysTop - h) * d, barW * d, h * d);
    }

    // white keys
    ctx.fillStyle = p.keyWhite;
    ctx.fillRect(0, keysTop * d, W, keysH * d);
    for (let n = 0; n < NOTES; n++) {
      if (isBlack(n + LOW)) continue;
      const x = this.#whiteIndex[n] * whiteW;
      if (peakSet.has(n) || n === hover) {
        ctx.globalAlpha = peakSet.has(n) ? 0.45 : 0.22;
        ctx.fillStyle = peakSet.has(n) ? p.red : p.blue;
        ctx.fillRect(x * d, keysTop * d, whiteW * d, keysH * d);
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = p.keyEdge;
      ctx.fillRect(Math.round(x * d), keysTop * d, 1, keysH * d);
    }
    // black keys
    for (let n = 0; n < NOTES; n++) {
      if (!isBlack(n + LOW)) continue;
      const x = this.#centre(n, whiteW) - blackW / 2;
      ctx.fillStyle = peakSet.has(n) ? p.red : n === hover ? p.blue : p.keyBlack;
      ctx.fillRect(x * d, keysTop * d, blackW * d, blackH * d);
    }
    ctx.fillStyle = p.ink;
    ctx.fillRect(0, Math.round(keysTop * d), W, 1);

    // octave names on the C keys
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'center';
    ctx.font = `${10.5 * d}px ${p.fontScore}`;
    ctx.fillStyle = p.keyLabel;
    for (let n = 0; n < NOTES; n++) {
      if ((n + LOW) % 12 === 0) ctx.fillText(noteName(n + LOW), this.#centre(n, whiteW) * d, (H / d - 4) * d);
    }

    // names of the notes that stand out, and of the key under the pointer
    ctx.font = `${13 * d}px ${p.fontScore}`;
    const label = (n, colour) => {
      const x = Math.min(this.#width - 14, Math.max(14, this.#centre(n, whiteW)));
      const y = Math.max(13, keysTop - this.#levels[n] * barsH - 5);
      ctx.fillStyle = colour;
      ctx.fillText(noteName(n + LOW), x * d, y * d);
    };
    for (const n of peaks) label(n, p.red);
    if (hover >= 0 && !peakSet.has(hover)) label(hover, p.blue);
    ctx.textAlign = 'start';
  }
}
