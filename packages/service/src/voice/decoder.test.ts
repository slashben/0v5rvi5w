import { expect, test } from 'vitest';
import { serve, type Recognizer, type Stream } from './decoder.js';

/** A recogniser whose text is one "w" per 1,600 samples heard, so partials change as audio arrives. */
function fake() {
  const fed: number[][] = [];
  const rec: Recognizer = {
    createStream: () => {
      const mine: number[] = [];
      fed.push(mine);
      let pending = 0;
      let finished = false;
      const s = {
        acceptWaveform: ({ samples }: { samples: Float32Array }) => { mine.push(samples.length); pending += samples.length; },
        inputFinished: () => { finished = true; },
        get pending() { return pending; }, set pending(n: number) { pending = n; },
        get total() { return mine.reduce((a, b) => a + b, 0); },
        get finished() { return finished; },
      };
      return s as unknown as Stream;
    },
    isReady: s => (s as any).pending > 0,
    decode: s => { (s as any).pending = 0; },
    getResult: s => ({ text: ' ' + 'w '.repeat(Math.floor((s as any).total / 1600)) }),
  };
  return { rec, fed };
}
function wire(rec: Recognizer) {
  let handler!: (m: any) => void;
  const sent: any[] = [];
  serve(rec, { on: h => { handler = h; }, send: m => sent.push(m) });
  return { say: (m: any) => handler(m), sent };
}
const pcm = (n: number): Float32Array => new Float32Array(n);

test('a partial is sent only when the text changed', () => {
  const { rec } = fake();
  const w = wire(rec);
  w.say({ t: 'open' });
  w.say({ t: 'audio', pcm: pcm(800) });
  w.say({ t: 'audio', pcm: pcm(800) });
  w.say({ t: 'audio', pcm: pcm(800) });
  w.say({ t: 'audio', pcm: pcm(800) });
  expect(w.sent).toEqual([{ t: 'partial', text: 'w' }, { t: 'partial', text: 'w w' }]);
});

test('end adds 0.8 s of silence, finishes the input and sends one final', () => {
  const { rec, fed } = fake();
  const w = wire(rec);
  w.say({ t: 'open' });
  w.say({ t: 'audio', pcm: pcm(1600) });
  w.say({ t: 'end' });
  expect(fed[0]).toEqual([1600, 12800]);
  expect(w.sent.at(-1)).toEqual({ t: 'final', text: 'w w w w w w w w w' });
  expect(w.sent.filter(m => m.t === 'final')).toHaveLength(1);
});

test('after a drop the next stream starts clean', () => {
  const { rec, fed } = fake();
  const w = wire(rec);
  w.say({ t: 'open' });
  w.say({ t: 'audio', pcm: pcm(3200) });
  w.say({ t: 'drop' });
  w.say({ t: 'open' });
  w.say({ t: 'end' });
  expect(fed).toHaveLength(2);
  expect(w.sent.at(-1)).toEqual({ t: 'final', text: 'w w w w w w w w' });
});

test('audio and end with no open stream are ignored', () => {
  const { rec, fed } = fake();
  const w = wire(rec);
  w.say({ t: 'audio', pcm: pcm(1600) });
  w.say({ t: 'end' });
  expect(fed).toHaveLength(0);
  expect(w.sent).toEqual([]);
});

test('a drop is always acknowledged, so the host knows what came before it', () => {
  const { rec } = fake();
  const w = wire(rec);
  w.say({ t: 'drop' });
  w.say({ t: 'open' });
  w.say({ t: 'drop' });
  expect(w.sent).toEqual([{ t: 'dropped' }, { t: 'dropped' }]);
});
