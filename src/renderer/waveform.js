// The sheet: zoomable waveform with time ruler, A-B loop band, markers and playhead,
// plus the whole-track overview strip above it.
//
// Two stacked canvases: `base` (waveform, redrawn only when the view changes) and
// `overlay` (playhead and hover line, redrawn every frame). All geometry is kept
// in CSS pixels and scaled by devicePixelRatio when drawing.

import { formatTime } from './i18n.js';
import { clamp, MIN_LOOP_SECONDS } from './engine.js';
import { FINEST_BUCKET_FRAMES } from './peaks.js';

const HEADER = 38; // ruler row + flag row
const FLAG_TOP = 19;
const FLAG_H = 16;
const TAB_W = 15;
const EDGE_GRAB = 6;
const DRAG_THRESHOLD = 3;
const TICK_STEPS = [0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1200, 3600];

export class WaveView {
  peaks = null;
  duration = 0;
  sampleRate = 48000;
  pxPerSec = 100;
  scroll = 0;
  /** True while the view is pinned to "whole track". */
  fit = true;
  loop = { a: 0, b: 0, on: false };
  markers = [];
  cue = 0;
  /** Auto-scroll with the playhead; suspended while the user scrolls elsewhere. */
  follow = true;
  width = 0;
  height = 0;

  #base;
  #overlay;
  #overview;
  #palette;
  #on;
  #dpr = 1;
  #dirty = true;
  #overviewDirty = true;
  #overviewCache = document.createElement('canvas');
  #pendingLoop = null;
  #drag = null;
  #hoverX = null;
  #lastOverlay = '';

  /**
   * @param {object} o
   * @param {() => object} o.palette  current colours
   * @param {object} o.on  callbacks: seek(t), loop(a, b, on), markersChanged(),
   *   markerRename(marker), contextMenu({clientX, clientY, time, marker}), viewChanged()
   */
  constructor({ base, overlay, overview, palette, on }) {
    this.#base = base;
    this.#overlay = overlay;
    this.#overview = overview;
    this.#palette = palette;
    this.#on = on;
    const ro = new ResizeObserver(() => this.#resize());
    ro.observe(base.parentElement);
    ro.observe(overview);
    this.#bindWave();
    this.#bindOverview();
  }

  // ---- public --------------------------------------------------------------

  setData({ peaks, duration, sampleRate }) {
    this.peaks = peaks;
    this.duration = duration;
    this.sampleRate = sampleRate;
    if (this.fit) this.zoomFit();
    else this.#clampView();
    this.invalidate();
  }

  invalidate() {
    this.#dirty = true;
    this.#overviewDirty = true;
  }

  get viewSeconds() {
    return this.width / this.pxPerSec;
  }

  timeAt(x) {
    return this.scroll + x / this.pxPerSec;
  }

  zoomFit() {
    this.fit = true;
    if (this.duration > 0 && this.width > 0) this.pxPerSec = this.width / this.duration;
    this.scroll = 0;
    this.#viewChanged();
  }

  zoomBy(factor, anchorX = this.width / 2) {
    if (!this.duration) return;
    const t = this.timeAt(anchorX);
    const min = this.#minPxPerSec();
    this.pxPerSec = clamp(this.pxPerSec * factor, min, this.#maxPxPerSec());
    this.fit = this.pxPerSec <= min * 1.0001;
    this.scroll = t - anchorX / this.pxPerSec;
    this.#clampView();
    this.#viewChanged();
  }

  /** Show `[a, b]` with a little air on both sides. */
  zoomRange(a, b) {
    if (!this.duration || b <= a) return;
    const span = (b - a) * 1.16;
    this.pxPerSec = clamp(this.width / span, this.#minPxPerSec(), this.#maxPxPerSec());
    this.fit = false;
    this.scroll = (a + b) / 2 - this.viewSeconds / 2;
    this.#clampView();
    this.#viewChanged();
  }

  setView(pxPerSec, scroll) {
    this.pxPerSec = clamp(pxPerSec, this.#minPxPerSec(), this.#maxPxPerSec());
    this.fit = this.pxPerSec <= this.#minPxPerSec() * 1.0001;
    this.scroll = scroll;
    this.#clampView();
    this.invalidate();
  }

  /** Scroll so `t` is on screen (used when jumping to markers and loops). */
  reveal(t) {
    const x = (t - this.scroll) * this.pxPerSec;
    if (x < 0 || x > this.width * 0.95) {
      this.scroll = t - this.viewSeconds * 0.2;
      this.#clampView();
      this.#viewChanged();
    }
    this.follow = true;
  }

  /** Called once per animation frame. */
  frame(pos, playing) {
    if (!this.width) return;
    if ((window.devicePixelRatio || 1) !== this.#dpr) this.#resize();
    if (playing && !this.#drag) {
      const x = (pos - this.scroll) * this.pxPerSec;
      const visible = x >= 0 && x <= this.width;
      if (!this.follow && visible) this.follow = true;
      if (this.follow && (x < 0 || x > this.width * 0.92)) {
        const before = this.scroll;
        this.scroll = pos - this.viewSeconds * 0.08;
        this.#clampView();
        if (this.scroll !== before) this.invalidate();
      }
    }
    const redraw = this.#dirty;
    if (this.#dirty) {
      this.#dirty = false;
      this.#drawBase();
    }
    const key = `${pos.toFixed(4)}|${this.#hoverX}|${this.cue}|${playing}`;
    if (redraw || this.#overviewDirty || key !== this.#lastOverlay) {
      this.#lastOverlay = key;
      this.#drawOverlay(pos);
      this.#drawOverview(pos);
    }
  }

  // ---- geometry ------------------------------------------------------------

  #x(t) {
    return (t - this.scroll) * this.pxPerSec;
  }

  #minPxPerSec() {
    return this.duration > 0 && this.width > 0 ? this.width / this.duration : 1;
  }

  #maxPxPerSec() {
    // two CSS pixels per finest peak bucket
    return Math.max(this.#minPxPerSec(), (this.sampleRate / FINEST_BUCKET_FRAMES) * 2);
  }

  #clampView() {
    const maxScroll = Math.max(0, this.duration - this.viewSeconds);
    this.scroll = clamp(this.scroll, 0, maxScroll);
  }

  #viewChanged() {
    this.invalidate();
    this.#on.viewChanged?.();
  }

  #resize() {
    const dpr = window.devicePixelRatio || 1;
    const r = this.#base.parentElement.getBoundingClientRect();
    this.width = r.width;
    this.height = r.height;
    this.#dpr = dpr;
    for (const c of [this.#base, this.#overlay]) {
      c.width = Math.max(1, Math.round(r.width * dpr));
      c.height = Math.max(1, Math.round(r.height * dpr));
    }
    const o = this.#overview.getBoundingClientRect();
    this.#overview.width = Math.max(1, Math.round(o.width * dpr));
    this.#overview.height = Math.max(1, Math.round(o.height * dpr));
    if (this.fit) this.zoomFit();
    else this.#clampView();
    this.invalidate();
  }

  // ---- drawing -------------------------------------------------------------

  #drawBase() {
    const canvas = this.#base;
    const ctx = canvas.getContext('2d');
    const d = this.#dpr;
    const W = canvas.width;
    const H = canvas.height;
    const p = this.#palette();
    const top = HEADER * d;
    const waveH = H - top;
    const mid = top + waveH / 2;
    const loop = this.#pendingLoop || this.loop;
    const hasRegion = loop.b - loop.a > 0;
    const xa = Math.round(this.#x(loop.a) * d);
    const xb = Math.round(this.#x(loop.b) * d);

    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = p.deck;
    ctx.fillRect(0, 0, W, top);
    ctx.fillStyle = p.rule;
    ctx.fillRect(0, top - 1, W, 1);
    if (!this.duration) return;

    if (hasRegion && loop.on) {
      ctx.fillStyle = p.highlighterFill;
      ctx.fillRect(xa, top, xb - xa, waveH);
    }

    // time ruler
    const step = TICK_STEPS.find((s) => s * this.pxPerSec >= 84) ?? 3600;
    const decimals = step < 0.1 ? 2 : step < 1 ? 1 : 0;
    const minor = step / 5;
    const viewEnd = Math.min(this.duration, this.scroll + this.viewSeconds);
    ctx.font = `${13 * d}px ${p.fontScore}`;
    ctx.textBaseline = 'alphabetic';
    if (minor * this.pxPerSec >= 7) {
      ctx.fillStyle = p.faint;
      for (let k = Math.ceil(this.scroll / minor); k * minor <= viewEnd; k++) {
        ctx.fillRect(Math.round(this.#x(k * minor) * d), 0, 1, 3 * d);
      }
    }
    for (let k = Math.floor(this.scroll / step); k * step <= viewEnd; k++) {
      const x = Math.round(this.#x(k * step) * d);
      ctx.fillStyle = p.rule;
      ctx.fillRect(x, top, 1, waveH);
      ctx.fillStyle = p.graphite;
      ctx.fillRect(x, 0, 1, 6 * d);
      ctx.fillText(formatTime(k * step, decimals), x + 4 * d, 14 * d);
    }

    // waveform
    if (this.peaks?.frames) {
      const framesPerPx = this.sampleRate / (this.pxPerSec * d);
      const { min, max, size, length } = this.peaks.level(framesPerPx);
      const gain = Math.min(8, 0.94 / Math.max(this.peaks.peak, 0.02)) * (waveH / 2);
      const startFrame = this.scroll * this.sampleRate;
      const split = hasRegion && loop.on;
      const inside = new Path2D();
      const outside = new Path2D();
      for (let x = 0; x < W; x++) {
        const f0 = startFrame + x * framesPerPx;
        const i0 = Math.floor(f0 / size);
        if (i0 >= length) break;
        const i1 = Math.min(length, Math.max(i0 + 1, Math.ceil((f0 + framesPerPx) / size)));
        let lo = min[i0];
        let hi = max[i0];
        for (let i = i0 + 1; i < i1; i++) {
          if (min[i] < lo) lo = min[i];
          if (max[i] > hi) hi = max[i];
        }
        const y0 = mid - hi * gain;
        const h = Math.max(1, (hi - lo) * gain);
        (split && (x < xa || x >= xb) ? outside : inside).rect(x, y0, 1, h);
      }
      ctx.fillStyle = p.waveDim;
      ctx.fill(outside);
      ctx.fillStyle = p.wave;
      ctx.fill(inside);
    }

    // markers: a blue pencil line with a name flag
    for (const { marker: m, x, w } of this.#flags()) {
      if (x > W || x + w < 0) continue;
      ctx.fillStyle = p.blue;
      ctx.globalAlpha = 0.7;
      ctx.fillRect(x, FLAG_TOP * d, Math.max(1, Math.round(d)), H - FLAG_TOP * d);
      ctx.globalAlpha = 1;
      ctx.fillRect(x, FLAG_TOP * d, w, FLAG_H * d);
      ctx.fillStyle = p.sheet;
      ctx.fillText(m.name, x + 5 * d, (FLAG_TOP + 12) * d);
    }

    // loop edges and their A / B tabs
    if (hasRegion || loop.on) {
      const edge = loop.on ? p.highlighterEdge : p.faint;
      const lineW = Math.max(2, Math.round(2 * d));
      ctx.font = `700 ${13 * d}px ${p.fontScore}`;
      const tab = (x, label) => {
        ctx.fillStyle = edge;
        ctx.fillRect(x, FLAG_TOP * d, TAB_W * d, FLAG_H * d);
        ctx.fillStyle = p.sheet;
        ctx.fillText(label, x + 3.5 * d, (FLAG_TOP + 12.5) * d);
      };
      ctx.fillStyle = edge;
      ctx.fillRect(xa, FLAG_TOP * d, lineW, H - FLAG_TOP * d);
      tab(xa, 'A');
      if (hasRegion) {
        ctx.fillStyle = edge;
        ctx.fillRect(xb - lineW, FLAG_TOP * d, lineW, H - FLAG_TOP * d);
        tab(xb - TAB_W * d, 'B');
      }
    }
  }

  /** Marker flags in device pixels (also sets the flag font on the base canvas). */
  #flags() {
    const ctx = this.#base.getContext('2d');
    const d = this.#dpr;
    ctx.font = `${12 * d}px ${this.#palette().fontUi}`;
    return this.markers.map((marker) => ({
      marker,
      x: Math.round(this.#x(marker.t) * d),
      w: Math.ceil(ctx.measureText(marker.name).width + 10 * d),
    }));
  }

  #drawOverlay(pos) {
    const canvas = this.#overlay;
    const ctx = canvas.getContext('2d');
    const d = this.#dpr;
    const W = canvas.width;
    const H = canvas.height;
    const p = this.#palette();
    ctx.clearRect(0, 0, W, H);
    if (!this.duration) return;

    if (this.#hoverX !== null && !this.#drag) {
      const x = Math.round(this.#hoverX * d);
      const t = clamp(this.timeAt(this.#hoverX), 0, this.duration);
      ctx.fillStyle = p.faint;
      ctx.fillRect(x, HEADER * d, 1, H - HEADER * d);
      ctx.font = `${13 * d}px ${p.fontScore}`;
      const label = formatTime(t, 2);
      const tw = ctx.measureText(label).width;
      const lx = x + 6 * d + tw > W ? x - 6 * d - tw : x + 6 * d;
      ctx.fillStyle = p.sheet;
      ctx.fillRect(lx - 3 * d, H - 22 * d, tw + 6 * d, 17 * d);
      ctx.fillStyle = p.graphite;
      ctx.fillText(label, lx, H - 9 * d);
    }

    // cue: where Enter restarts from
    const cx = this.#x(this.cue) * d;
    if (cx >= 0 && cx <= W) {
      ctx.strokeStyle = p.red;
      ctx.lineWidth = Math.max(1, d);
      ctx.beginPath();
      ctx.moveTo(cx - 5 * d, HEADER * d - 1);
      ctx.lineTo(cx + 5 * d, HEADER * d - 1);
      ctx.lineTo(cx, HEADER * d - 8 * d);
      ctx.closePath();
      ctx.stroke();
    }

    // playhead: the red pencil
    const x = this.#x(pos) * d;
    if (x >= -6 * d && x <= W + 6 * d) {
      const w = Math.max(1, Math.round(1.5 * d));
      ctx.fillStyle = p.red;
      ctx.fillRect(Math.round(x - w / 2), 0, w, H);
      ctx.beginPath();
      ctx.moveTo(x - 5.5 * d, 0);
      ctx.lineTo(x + 5.5 * d, 0);
      ctx.lineTo(x, 8 * d);
      ctx.closePath();
      ctx.fill();
    }
  }

  #renderOverviewCache() {
    const cache = this.#overviewCache;
    const W = this.#overview.width;
    const H = this.#overview.height;
    cache.width = W;
    cache.height = H;
    if (!this.peaks?.frames || !this.duration) return;
    const ctx = cache.getContext('2d');
    const p = this.#palette();
    const framesPerPx = (this.duration * this.sampleRate) / W;
    const { min, max, size, length } = this.peaks.level(framesPerPx);
    const gain = Math.min(8, 0.9 / Math.max(this.peaks.peak, 0.02)) * (H / 2);
    const path = new Path2D();
    for (let x = 0; x < W; x++) {
      const i0 = Math.floor((x * framesPerPx) / size);
      if (i0 >= length) break;
      const i1 = Math.min(length, Math.max(i0 + 1, Math.ceil(((x + 1) * framesPerPx) / size)));
      let lo = min[i0];
      let hi = max[i0];
      for (let i = i0 + 1; i < i1; i++) {
        if (min[i] < lo) lo = min[i];
        if (max[i] > hi) hi = max[i];
      }
      path.rect(x, H / 2 - hi * gain, 1, Math.max(1, (hi - lo) * gain));
    }
    ctx.globalAlpha = 0.72;
    ctx.fillStyle = p.wave;
    ctx.fill(path);
  }

  #drawOverview(pos) {
    const canvas = this.#overview;
    const ctx = canvas.getContext('2d');
    const d = this.#dpr;
    const W = canvas.width;
    const H = canvas.height;
    const p = this.#palette();
    ctx.fillStyle = p.deck;
    ctx.fillRect(0, 0, W, H);
    if (!this.duration) return;
    const sx = W / this.duration;

    // the part currently on the sheet
    const vx = this.scroll * sx;
    const vw = Math.max(3 * d, Math.min(this.viewSeconds, this.duration) * sx);
    ctx.fillStyle = p.sheet;
    ctx.fillRect(vx, 0, vw, H);

    const loop = this.#pendingLoop || this.loop;
    if (loop.b - loop.a > 0) {
      const lx = loop.a * sx;
      const lw = Math.max(d, (loop.b - loop.a) * sx);
      if (loop.on) {
        ctx.fillStyle = p.highlighterFill;
        ctx.fillRect(lx, 0, lw, H);
      }
      ctx.fillStyle = loop.on ? p.highlighterEdge : p.faint;
      ctx.fillRect(lx, 0, Math.max(1, d), H);
      ctx.fillRect(lx + lw - Math.max(1, d), 0, Math.max(1, d), H);
    }

    if (this.#overviewDirty) {
      this.#overviewDirty = false;
      this.#renderOverviewCache();
    }
    if (this.#overviewCache.width) ctx.drawImage(this.#overviewCache, 0, 0);

    ctx.fillStyle = p.blue;
    for (const m of this.markers) ctx.fillRect(Math.round(m.t * sx), 0, Math.max(1, Math.round(d)), 7 * d);

    ctx.strokeStyle = p.inkSoft;
    ctx.lineWidth = Math.max(1, d);
    ctx.strokeRect(vx + ctx.lineWidth / 2, ctx.lineWidth / 2, vw - ctx.lineWidth, H - ctx.lineWidth);

    ctx.fillStyle = p.red;
    ctx.fillRect(Math.round(pos * sx - d / 2), 0, Math.max(1, Math.round(1.5 * d)), H);
  }

  // ---- interaction ---------------------------------------------------------

  #point(e, el = this.#overlay) {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  #hit(x, y) {
    if (!this.duration) return null;
    const inFlagRow = y >= FLAG_TOP && y < FLAG_TOP + FLAG_H;
    if (inFlagRow) {
      const dx = x * this.#dpr;
      // later markers are painted on top, so test them first
      for (const f of this.#flags().reverse()) {
        if (dx >= f.x && dx <= f.x + f.w) return { type: 'marker', marker: f.marker };
      }
    }
    const loop = this.loop;
    if (loop.b - loop.a > 0) {
      const xa = this.#x(loop.a);
      const xb = this.#x(loop.b);
      if (inFlagRow && x >= xa && x <= xa + TAB_W) return { type: 'edge', which: 'a' };
      if (inFlagRow && x <= xb && x >= xb - TAB_W) return { type: 'edge', which: 'b' };
      const da = Math.abs(x - xa);
      const db = Math.abs(x - xb);
      if (Math.min(da, db) <= EDGE_GRAB) return { type: 'edge', which: da <= db ? 'a' : 'b' };
    }
    return null;
  }

  #bindWave() {
    const el = this.#overlay;

    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.duration) return;
      const { x, y } = this.#point(e);
      const hit = this.#hit(x, y);
      el.setPointerCapture(e.pointerId);
      if (hit?.type === 'edge') {
        this.#drag = { type: 'edge', fixed: hit.which === 'a' ? this.loop.b : this.loop.a };
      } else if (hit?.type === 'marker') {
        this.#drag = { type: 'marker', marker: hit.marker, x0: x, moved: false };
      } else {
        this.#drag = { type: 'select', x0: x, t0: clamp(this.timeAt(x), 0, this.duration), moved: false };
      }
    });

    el.addEventListener('pointermove', (e) => {
      const { x, y } = this.#point(e);
      this.#hoverX = x;
      const drag = this.#drag;
      if (!drag) {
        const hit = this.#hit(x, y);
        el.style.cursor = hit?.type === 'edge' ? 'ew-resize' : hit?.type === 'marker' ? 'pointer' : 'text';
        return;
      }
      // dragging past either side scrolls the sheet
      const over = x < 0 ? x : x > this.width ? x - this.width : 0;
      if (over) {
        this.scroll += (over / this.pxPerSec) * 0.5;
        this.#clampView();
      }
      const t = clamp(this.timeAt(x), 0, this.duration);
      if (drag.type === 'edge') {
        this.#pendingLoop = { a: Math.min(t, drag.fixed), b: Math.max(t, drag.fixed), on: this.loop.on };
      } else if (drag.moved || Math.abs(x - drag.x0) > DRAG_THRESHOLD) {
        drag.moved = true;
        if (drag.type === 'marker') drag.marker.t = t;
        else this.#pendingLoop = { a: Math.min(t, drag.t0), b: Math.max(t, drag.t0), on: true };
      }
      this.invalidate();
    });

    el.addEventListener('pointerup', (e) => {
      const drag = this.#drag;
      if (!drag) return;
      this.#drag = null;
      const pending = this.#pendingLoop;
      this.#pendingLoop = null;
      this.invalidate();
      const { x } = this.#point(e);
      const usable = pending && pending.b - pending.a >= MIN_LOOP_SECONDS;
      if (drag.type === 'edge') {
        if (usable) this.#on.loop(pending.a, pending.b, pending.on);
      } else if (drag.type === 'marker') {
        if (drag.moved) this.#on.markersChanged();
        else this.#on.seek(drag.marker.t);
      } else if (drag.moved) {
        if (usable) this.#on.loop(pending.a, pending.b, true);
      } else {
        this.#on.seek(clamp(this.timeAt(x), 0, this.duration));
      }
    });

    el.addEventListener('pointercancel', () => {
      this.#drag = null;
      this.#pendingLoop = null;
      this.invalidate();
    });

    el.addEventListener('pointerleave', () => {
      this.#hoverX = null;
    });

    el.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (!this.duration) return;
        const { x } = this.#point(e);
        const unit = e.deltaMode === 1 ? 33 : 1;
        const horizontal = e.shiftKey || (Math.abs(e.deltaX) > Math.abs(e.deltaY) && !e.ctrlKey);
        if (horizontal) {
          const dx = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) * unit;
          this.follow = false;
          this.scroll += dx / this.pxPerSec;
          this.#clampView();
          this.#viewChanged();
        } else {
          // ctrl+wheel is what a trackpad pinch sends: small deltas, so scale them up
          this.zoomBy(Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0016)), x);
        }
      },
      { passive: false },
    );

    el.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (!this.duration) return;
      const { x, y } = this.#point(e);
      const hit = this.#hit(x, y);
      this.#on.contextMenu({
        clientX: e.clientX,
        clientY: e.clientY,
        time: clamp(this.timeAt(x), 0, this.duration),
        marker: hit?.type === 'marker' ? hit.marker : null,
      });
    });

    el.addEventListener('dblclick', (e) => {
      if (!this.duration) return;
      const { x, y } = this.#point(e);
      const hit = this.#hit(x, y);
      if (hit?.type === 'marker') {
        this.#on.markerRename(hit.marker);
      } else if (!hit && this.markers.length) {
        // select the section between the neighbouring markers
        const t = this.timeAt(x);
        let a = 0;
        let b = this.duration;
        for (const m of this.markers) {
          if (m.t <= t && m.t > a) a = m.t;
          if (m.t > t && m.t < b) b = m.t;
        }
        if (b - a >= MIN_LOOP_SECONDS) this.#on.loop(a, b, true);
      }
    });
  }

  #bindOverview() {
    const el = this.#overview;
    let dragging = false;
    const go = (e) => {
      if (!this.duration) return;
      const { x } = this.#point(e, el);
      const r = el.getBoundingClientRect();
      this.follow = false;
      this.scroll = (x / r.width) * this.duration - this.viewSeconds / 2;
      this.#clampView();
      this.#viewChanged();
    };
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      el.setPointerCapture(e.pointerId);
      go(e);
    });
    el.addEventListener('pointermove', (e) => {
      if (dragging) go(e);
    });
    const stop = () => {
      dragging = false;
    };
    el.addEventListener('pointerup', stop);
    el.addEventListener('pointercancel', stop);
  }
}
