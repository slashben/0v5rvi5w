const TARGET = 16000;

/**
 * Turns audio at any sample rate into 16 kHz frames of a fixed size. A higher rate is averaged down (each
 * output sample is the mean of the input it covers); a lower rate is filled in linearly. What does not fill a
 * frame waits for the next block.
 */
export class Resampler {
  private readonly ratio: number;
  private out: Float32Array;
  private n = 0;
  // Averaging down: the sum and the amount of input gathered for the output sample in progress.
  private sum = 0;
  private got = 0;
  // Filling in: the previous input sample, and how far past it the next output sample lies.
  private prev: number | undefined;
  private at = 0;

  constructor(fromRate: number, private readonly frame: number = 1600) {
    this.ratio = fromRate / TARGET;
    this.out = new Float32Array(frame);
  }

  push(block: Float32Array): Float32Array[] {
    const frames: Float32Array[] = [];
    const emit = (v: number): void => {
      this.out[this.n++] = v;
      if (this.n === this.frame) { frames.push(this.out); this.out = new Float32Array(this.frame); this.n = 0; }
    };
    const { ratio } = this;
    if (ratio === 1) { for (const x of block) emit(x); return frames; }
    if (ratio > 1) {
      for (const x of block) {
        let left = 1;
        while (left > 1e-9) {
          const take = Math.min(ratio - this.got, left);
          this.sum += x * take; this.got += take; left -= take;
          if (this.got >= ratio - 1e-9) { emit(this.sum / ratio); this.sum = 0; this.got = 0; }
        }
      }
      return frames;
    }
    for (const x of block) {
      if (this.prev === undefined) { this.prev = x; continue; }
      while (this.at < 1) { emit(this.prev + (x - this.prev) * this.at); this.at += ratio; }
      this.at -= 1;
      this.prev = x;
    }
    return frames;
  }
}
