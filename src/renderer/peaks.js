// Min/max summary of the audio for drawing, built incrementally while decoding.
// Level 0 has one bucket per 64 frames; level 1 one per 1024 for zoomed-out views.

const SIZE0 = 64;
const RATIO = 16;

export class Peaks {
  frames = 0;
  /** Largest absolute sample seen, for display normalisation. */
  peak = 0;
  #cap = 1 << 14;
  #min0 = new Float32Array(this.#cap);
  #max0 = new Float32Array(this.#cap);
  #min1 = new Float32Array(this.#cap / RATIO);
  #max1 = new Float32Array(this.#cap / RATIO);
  #len0 = 0;
  #len1 = 0;

  #grow(buckets) {
    if (buckets <= this.#cap) return;
    let cap = this.#cap;
    while (cap < buckets) cap *= 2;
    const widen = (old, size) => {
      const next = new Float32Array(size);
      next.set(old);
      return next;
    };
    this.#min0 = widen(this.#min0, cap);
    this.#max0 = widen(this.#max0, cap);
    this.#min1 = widen(this.#min1, cap / RATIO);
    this.#max1 = widen(this.#max1, cap / RATIO);
    this.#cap = cap;
  }

  /** Append planar stereo samples. */
  append(left, right) {
    const n = left.length;
    if (!n) return;
    this.#grow(Math.ceil((this.frames + n) / SIZE0));
    const min0 = this.#min0;
    const max0 = this.#max0;

    let bucket = Math.floor(this.frames / SIZE0);
    let fill = this.frames % SIZE0;
    const firstBucket = bucket;
    let lo = fill ? min0[bucket] : Infinity;
    let hi = fill ? max0[bucket] : -Infinity;
    for (let i = 0; i < n; i++) {
      const l = left[i];
      const r = right[i];
      if (l < lo) lo = l;
      if (r < lo) lo = r;
      if (l > hi) hi = l;
      if (r > hi) hi = r;
      if (++fill === SIZE0) {
        min0[bucket] = lo;
        max0[bucket] = hi;
        if (-lo > this.peak) this.peak = -lo;
        if (hi > this.peak) this.peak = hi;
        bucket++;
        fill = 0;
        lo = Infinity;
        hi = -Infinity;
      }
    }
    if (fill) {
      min0[bucket] = lo;
      max0[bucket] = hi;
      if (-lo > this.peak) this.peak = -lo;
      if (hi > this.peak) this.peak = hi;
    }
    this.frames += n;
    this.#len0 = Math.ceil(this.frames / SIZE0);

    // Refresh the level-1 buckets covering what was just written.
    this.#len1 = Math.ceil(this.#len0 / RATIO);
    for (let j = Math.floor(firstBucket / RATIO); j < this.#len1; j++) {
      const end = Math.min(this.#len0, (j + 1) * RATIO);
      let a = Infinity;
      let b = -Infinity;
      for (let i = j * RATIO; i < end; i++) {
        if (min0[i] < a) a = min0[i];
        if (max0[i] > b) b = max0[i];
      }
      this.#min1[j] = a;
      this.#max1[j] = b;
    }
  }

  /** Pick the coarsest level that still resolves `framesPerPixel`. */
  level(framesPerPixel) {
    return framesPerPixel >= SIZE0 * RATIO * 2
      ? { min: this.#min1, max: this.#max1, size: SIZE0 * RATIO, length: this.#len1 }
      : { min: this.#min0, max: this.#max0, size: SIZE0, length: this.#len0 };
  }
}

export const FINEST_BUCKET_FRAMES = SIZE0;
