// Playback engine: time-stretch / pitch-shift / A-B loop on top of Signalsmith Stretch.
//
// The stretch node maps *heard* audio-context time to a position in the source:
//     position(t) = seg.input + (t - seg.output) * seg.rate      (wrapped inside the loop)
// Every change (play, seek, new speed...) replaces that mapping with a new segment.
// We keep an exact mirror of the active segment here, so the playhead is computed
// locally instead of waiting on messages from the audio thread.

import SignalsmithStretch from './vendor/signalsmith-stretch.mjs';

const STRETCH_MODULE_URL = new URL('./vendor/signalsmith-stretch.mjs', import.meta.url).href;
SignalsmithStretch.moduleUrl = STRETCH_MODULE_URL;

// Tuned for pitch accuracy, which the library's default set-up lacks:
//  - `splitComputation` makes the node's playback buffer one hop longer. Without it
//    the stretcher analyses a truncated block and everything drifts sharp by about
//    half a hertz (a slowed-down A at 110 Hz comes out 8 cents high).
//  - hops of an eighth of a block instead of a quarter halve the error that
//    pitch shifting adds on top (a few cents, more below 150 Hz).
// With these, a pure speed change is pitch-exact.
const STRETCH_CONFIG = { blockMs: 120, intervalMs: 15, splitComputation: true };

export const MIN_RATE = 0.2;
export const MAX_RATE = 2;
export const MIN_LOOP_SECONDS = 0.05;

/** [L->L, L->R, R->L, R->R] gains for each channel mode. */
const CHANNEL_MATRIX = {
  stereo: [1, 0, 0, 1],
  left: [1, 1, 0, 0],
  right: [0, 0, 1, 1],
  mono: [0.5, 0.5, 0.5, 0.5],
  // L-R cancels whatever is panned dead centre (usually lead vocal / bass).
  karaoke: [1, 1, -1, -1],
};

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export class Engine extends EventTarget {
  /** @type {AudioContext} */ ctx = null;
  stretch = null;
  /** @type {AnalyserNode} */ analyser = null;

  duration = 0;
  playing = false;
  rate = 1;
  /** Pitch shift in semitones (fractional part = cents). */
  semitones = 0;
  formant = false;
  volume = 1;
  channelMode = 'stereo';
  loop = { a: 0, b: 0, on: false };
  /** Position where playback was last started; "replay" returns here. */
  cue = 0;

  #seg = { active: false, input: 0, output: 0, rate: 1, loopStart: 0, loopEnd: 0 };
  #pausedPos = 0;
  // After a (re)start the output stays muted until `#startAt` while the stretcher
  // settles, so the first note is heard at full level instead of fading in.
  #startAt = 0;
  #startPos = 0;
  #preroll = 0.15;
  #loopCount = 0;
  #gate = null;
  #master = null;
  #matrix = [];
  #suspendTimer = 0;

  async init() {
    let ctx = new AudioContext({ latencyHint: 'playback' });
    // Keep memory bounded on high-rate interfaces: 48 kHz is plenty for this job.
    if (ctx.sampleRate > 48000 || ctx.sampleRate < 44100) {
      await ctx.close();
      ctx = new AudioContext({ latencyHint: 'playback', sampleRate: 48000 });
    }
    this.ctx = ctx;

    this.stretch = await SignalsmithStretch(ctx);
    await this.stretch.configure(STRETCH_CONFIG);
    this.#preroll = (await this.stretch.latency()) + 0.04;

    this.#gate = new GainNode(ctx, { gain: 0 });
    const splitter = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
    const merger = new ChannelMergerNode(ctx, { numberOfInputs: 2 });
    this.#master = new GainNode(ctx, { gain: this.volume });
    this.analyser = new AnalyserNode(ctx, {
      fftSize: 32768,
      smoothingTimeConstant: 0.55,
      channelCount: 1,
      channelCountMode: 'explicit',
    });

    this.stretch.connect(this.#gate).connect(splitter);
    // 2x2 mixing matrix: index = input*2 + output
    for (let i = 0; i < 4; i++) {
      const g = new GainNode(ctx, { gain: CHANNEL_MATRIX.stereo[i] });
      splitter.connect(g, i >> 1);
      g.connect(merger, 0, i & 1);
      this.#matrix.push(g);
    }
    merger.connect(this.#master).connect(ctx.destination);
    merger.connect(this.analyser);

    setInterval(() => this.#tick(), 40);
  }

  get sampleRate() {
    return this.ctx.sampleRate;
  }

  // ---- source data ---------------------------------------------------------

  /** Drop the loaded audio and return to an empty, stopped state. */
  async reset() {
    this.#stopOutput(0);
    this.playing = false;
    this.duration = 0;
    this.#pausedPos = 0;
    this.cue = 0;
    this.loop = { a: 0, b: 0, on: false };
    await this.stretch.dropBuffers();
    this.#emit('state');
  }

  /**
   * Hand the whole decoded file to the audio thread (the arrays are transferred,
   * not copied). It has to be ONE buffer per channel: the stretch node's reader
   * mis-indexes when the audio is split over several appended buffers.
   */
  async setSource(left, right) {
    const frames = left.length;
    await this.stretch.dropBuffers();
    await this.stretch.addBuffers([left, right], [left.buffer, right.buffer]);
    this.duration = frames / this.sampleRate;
    this.#emit('state');
  }

  // ---- transport -----------------------------------------------------------

  /** Source position (seconds) being heard right now. */
  get position() {
    if (!this.playing) return this.#pausedPos;
    return this.#positionAt(this.#heardTime());
  }

  async play(from) {
    if (!this.duration) return;
    clearTimeout(this.#suspendTimer);
    if (this.ctx.state !== 'running') await this.ctx.resume();
    let pos = from ?? this.#pausedPos;
    if (pos >= this.duration - 0.02) pos = this.#loopUsable() ? this.loop.a : 0;
    this.cue = pos;
    this.playing = true;
    this.#start(pos);
    this.#emit('state');
  }

  pause() {
    if (!this.playing) return;
    this.#pausedPos = clamp(this.position, 0, this.duration);
    this.playing = false;
    this.#stopOutput(this.#pausedPos);
    // Let the tail ring out, then stop burning CPU on silence.
    this.#suspendTimer = setTimeout(() => {
      if (!this.playing) this.ctx.suspend();
    }, 1000);
    this.#emit('state');
  }

  toggle() {
    return this.playing ? this.pause() : this.play();
  }

  /** Jump back to the loop start (or the last cue point) and play. */
  replay() {
    return this.play(this.#loopUsable() ? this.loop.a : this.cue);
  }

  seek(pos) {
    pos = clamp(pos, 0, this.duration);
    if (this.playing) {
      this.cue = pos;
      this.#start(pos);
    } else {
      this.#pausedPos = pos;
      this.cue = pos;
    }
    this.#emit('seek');
  }

  // ---- parameters ----------------------------------------------------------

  setRate(rate) {
    rate = clamp(rate, MIN_RATE, MAX_RATE);
    if (rate === this.rate) return;
    this.rate = rate;
    this.#retime();
    this.#emit('params');
  }

  setPitch(semitones) {
    semitones = clamp(semitones, -24, 24);
    if (semitones === this.semitones) return;
    this.semitones = semitones;
    this.#retime();
    this.#emit('params');
  }

  setFormant(on) {
    this.formant = !!on;
    this.#retime();
    this.#emit('params');
  }

  setVolume(volume) {
    this.volume = clamp(volume, 0, 1.5);
    this.#master?.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.015);
    this.#emit('params');
  }

  setChannelMode(mode) {
    const gains = CHANNEL_MATRIX[mode];
    if (!gains) return;
    this.channelMode = mode;
    this.#matrix.forEach((g, i) => g.gain.setTargetAtTime(gains[i], this.ctx.currentTime, 0.015));
    this.#emit('params');
  }

  /**
   * Set the A-B region. A playhead that ends up outside the region moves to A,
   * so a freshly marked loop is what plays next (or is heard straight away).
   */
  setLoop(a, b, on = this.loop.on) {
    a = clamp(a, 0, this.duration);
    b = clamp(b, 0, this.duration);
    if (b < a) [a, b] = [b, a];
    this.loop = { a, b, on: !!on };
    if (this.playing) {
      const pos = this.#positionAt(this.ctx.currentTime);
      if (this.#loopUsable() && (pos < a || pos >= b)) this.#start(a);
      else this.#retime();
    } else if (this.#loopUsable() && (this.#pausedPos < a || this.#pausedPos >= b - 1e-3)) {
      this.#pausedPos = a;
      this.cue = a;
      this.#emit('seek');
    }
    this.#emit('loop');
  }

  /** Sound a short reference tone (clicking a piano key). */
  async playNote(midi) {
    const ctx = this.ctx;
    clearTimeout(this.#suspendTimer);
    if (ctx.state !== 'running') await ctx.resume();
    const now = ctx.currentTime;
    const osc = new OscillatorNode(ctx, { type: 'triangle', frequency: 440 * 2 ** ((midi - 69) / 12) });
    const env = new GainNode(ctx, { gain: 0 });
    env.gain.setValueAtTime(0, now);
    env.gain.linearRampToValueAtTime(0.25 * this.volume, now + 0.008);
    env.gain.setTargetAtTime(0, now + 0.06, 0.3);
    osc.connect(env).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 1.8);
    if (!this.playing) {
      this.#suspendTimer = setTimeout(() => {
        if (!this.playing) ctx.suspend();
      }, 2400);
    }
  }

  // ---- internals -----------------------------------------------------------

  #emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  #loopUsable() {
    return this.loop.on && this.loop.b - this.loop.a >= MIN_LOOP_SECONDS;
  }

  /** Context time of the audio currently leaving the speakers. */
  #heardTime() {
    const ctx = this.ctx;
    const ts = ctx.getOutputTimestamp();
    if (ts.contextTime > 0 && ts.performanceTime > 0) {
      const t = ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
      if (t <= ctx.currentTime + 0.05 && t > ctx.currentTime - 0.5) return t;
    }
    return ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
  }

  /** The mapping without loop wrapping or clamping. */
  #rawAt(t) {
    const s = this.#seg;
    return s.active ? s.input + (t - s.output) * s.rate : s.input;
  }

  #positionAt(t) {
    const s = this.#seg;
    if (!s.active) return s.input;
    if (t < this.#startAt) return this.#startPos;
    let p = this.#rawAt(t);
    const len = s.loopEnd - s.loopStart;
    if (len > 0 && p >= s.loopEnd) p = s.loopStart + ((p - s.loopStart) % len);
    return clamp(p, 0, this.duration);
  }

  #segmentParams(pos) {
    // The loop only engages when we are in front of B: starting past it plays on to the end.
    const looping = this.#loopUsable() && pos < this.loop.b - 1e-3;
    return {
      rate: this.rate,
      semitones: this.semitones,
      formantCompensation: this.formant,
      loopStart: looping ? this.loop.a : 0,
      loopEnd: looping ? this.loop.b : 0,
    };
  }

  #apply(seg) {
    this.#seg = seg;
    this.#loopCount = 0;
    this.stretch.schedule(seg);
  }

  /** Start playing `pos`, heard after a short muted pre-roll. */
  #start(pos) {
    const now = this.ctx.currentTime;
    const startAt = now + this.#preroll;
    const params = this.#segmentParams(pos);
    this.#startAt = startAt;
    this.#startPos = pos;
    this.#apply({ active: true, output: now, input: pos - this.#preroll * params.rate, ...params });

    const g = this.#gate.gain;
    g.cancelScheduledValues(now);
    g.setTargetAtTime(0, now, 0.004); // quick fade of whatever was playing
    g.setValueAtTime(0, startAt - 0.006);
    g.linearRampToValueAtTime(1, startAt);
  }

  /** Re-issue the running segment with current parameters, keeping the position continuous. */
  #retime() {
    if (!this.playing) return;
    const now = this.ctx.currentTime;
    const s = this.#seg;
    let pos = this.#rawAt(now);
    const len = s.loopEnd - s.loopStart;
    if (len > 0 && pos >= s.loopEnd) pos = s.loopStart + ((pos - s.loopStart) % len);
    // Still inside the muted pre-roll: judge the loop by where playback is headed.
    const target = now < this.#startAt ? this.#startPos : pos;
    this.#apply({ active: true, output: now, input: pos, ...this.#segmentParams(target) });
  }

  #stopOutput(pos) {
    if (!this.ctx) return;
    const now = this.ctx.currentTime;
    this.#apply({ active: false, output: now, input: pos, ...this.#segmentParams(pos) });
    const g = this.#gate.gain;
    g.cancelScheduledValues(now);
    g.setTargetAtTime(0, now, 0.012);
  }

  #tick() {
    if (!this.playing) return;
    const s = this.#seg;
    const now = this.ctx.currentTime;
    const raw = this.#rawAt(now);
    const len = s.loopEnd - s.loopStart;
    if (len > 0) {
      const count = raw >= s.loopEnd ? Math.floor((raw - s.loopStart) / len) : 0;
      if (count > this.#loopCount) {
        this.#loopCount = count;
        this.#emit('looped');
      }
    } else if (raw >= this.duration) {
      this.#pausedPos = this.duration;
      this.playing = false;
      this.#stopOutput(this.duration);
      this.#emit('state');
      this.#emit('ended');
    }
  }
}

/**
 * Render `[start, end)` of a planar stereo source through the same stretcher,
 * offline. Returns an AudioBuffer of the processed audio.
 */
export async function renderOffline({ left, right, sampleRate, rate, semitones, formant, gains }) {
  const frames = left.length;
  const outFrames = Math.ceil(frames / rate);
  // Pre-roll (comfortably longer than the stretcher's latency) so it is in steady
  // state when the wanted audio begins; the caller skips these frames.
  const leadFrames = Math.round(0.3 * sampleRate);

  const ctx = new OfflineAudioContext(2, outFrames + leadFrames, sampleRate);
  const stretch = await SignalsmithStretch(ctx);
  await stretch.configure(STRETCH_CONFIG);
  await stretch.addBuffers([left, right], [left.buffer, right.buffer]);
  await stretch.schedule({
    active: true,
    output: 0,
    input: -(leadFrames / sampleRate) * rate,
    rate,
    semitones,
    formantCompensation: !!formant,
  });

  const splitter = new ChannelSplitterNode(ctx, { numberOfOutputs: 2 });
  const merger = new ChannelMergerNode(ctx, { numberOfInputs: 2 });
  stretch.connect(splitter);
  const matrix = gains || CHANNEL_MATRIX.stereo;
  for (let i = 0; i < 4; i++) {
    const g = new GainNode(ctx, { gain: matrix[i] });
    splitter.connect(g, i >> 1);
    g.connect(merger, 0, i & 1);
  }
  merger.connect(ctx.destination);

  const rendered = await ctx.startRendering();
  return { buffer: rendered, skipFrames: leadFrames, frames: outFrames };
}

export function channelGains(mode) {
  return CHANNEL_MATRIX[mode] || CHANNEL_MATRIX.stereo;
}
