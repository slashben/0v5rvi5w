import { expect, it } from 'vitest';
import { Resampler } from './resample';

const feed = (r: Resampler, samples: Float32Array, block = 128): Float32Array[] => {
  const out: Float32Array[] = [];
  for (let i = 0; i < samples.length; i += block) out.push(...r.push(samples.subarray(i, i + block)));
  return out;
};

it('audio already at 16 kHz is only cut into frames', () => {
  const r = new Resampler(16000);
  const input = Float32Array.from({ length: 1664 }, (_, i) => i / 2000);
  expect(feed(r, input.subarray(0, 1536))).toEqual([]);
  const frames = r.push(input.subarray(1536));
  expect(frames).toHaveLength(1);
  expect(Array.from(frames[0])).toEqual(Array.from(input.subarray(0, 1600)));
  // The 64 samples left over start the next frame.
  const next = r.push(new Float32Array(1536).fill(1));
  expect(next).toHaveLength(1);
  expect(next[0][0]).toBeCloseTo(1600 / 2000);
  expect(next[0][64]).toBe(1);
});

it('48 kHz becomes a third as many samples with the same level', () => {
  const frames = feed(new Resampler(48000), new Float32Array(4800).fill(0.5));
  expect(frames).toHaveLength(1);
  expect(frames[0]).toHaveLength(1600);
  for (const v of frames[0]) expect(v).toBeCloseTo(0.5, 6);
});

it('44.1 kHz keeps its length in time across many blocks', () => {
  const r = new Resampler(44100);
  const first = feed(r, new Float32Array(44100).fill(0.25)).length;
  expect([9, 10]).toContain(first);
  const second = feed(r, new Float32Array(44100).fill(0.25)).length;
  expect([19, 20]).toContain(first + second);
  const third = feed(r, new Float32Array(441).fill(0.25)).length; // 10 ms more settles any rounding
  expect(first + second + third).toBe(20);
});

it('a lower rate is filled in smoothly', () => {
  const frames = feed(new Resampler(8000), Float32Array.from({ length: 1700 }, (_, i) => i));
  expect(frames.length).toBeGreaterThanOrEqual(2);
  const all = frames.flatMap(f => Array.from(f));
  for (let i = 1; i < all.length; i++) expect(all[i]).toBeGreaterThanOrEqual(all[i - 1]);
  expect(all[1] - all[0]).toBeCloseTo(0.5, 6);
});

it('a frame size can be chosen', () => {
  expect(new Resampler(16000, 400).push(new Float32Array(1000))).toHaveLength(2);
});
