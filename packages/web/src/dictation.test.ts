import { beforeEach, expect, it } from 'vitest';
import { browserRecognizer, failureText, listen, splice } from './dictation';
import { FakeRecognizer } from './dictation.fake';

const run = (lang = 'en-US') => {
  const phases: string[] = []; const texts: string[] = []; const ends: (string | undefined)[] = [];
  const s = listen(FakeRecognizer, lang, { onPhase: p => phases.push(p), onText: t => texts.push(t), onEnd: f => ends.push(f) });
  return { s, phases, texts, ends };
};
const settle = () => new Promise(r => setTimeout(r, 0));
beforeEach(() => FakeRecognizer.reset());

it('starts on-device, continuous, with interim results', async () => {
  const { phases } = run('en-GB'); await settle();
  const r = FakeRecognizer.last!;
  expect([r.started, r.processLocally, r.continuous, r.interimResults, r.lang]).toEqual([true, true, true, true, 'en-GB']);
  expect(phases).toEqual(['listening']);
});
it('reports the joined, trimmed text of all results', async () => {
  const { texts } = run(); await settle();
  FakeRecognizer.last!.say(' fix the', ' flaky test ');
  expect(texts).toEqual(['fix the flaky test']);
});
it('installs a downloadable pack, then listens', async () => {
  FakeRecognizer.availability = 'downloadable';
  const { phases } = run(); await settle();
  expect(FakeRecognizer.installs).toBe(1);
  expect(phases).toEqual(['downloading', 'listening']);
});
it('does not start when stopped during the download', async () => {
  FakeRecognizer.availability = 'downloadable';
  const { s, ends } = run(); s.stop(); await settle();
  expect(FakeRecognizer.last).toBeUndefined();
  expect(ends).toEqual([undefined]);
});
it('fails without starting when the language has no on-device pack', async () => {
  FakeRecognizer.availability = 'unavailable';
  const { ends } = run('he-IL'); await settle();
  expect(FakeRecognizer.last).toBeUndefined();
  expect(ends).toEqual(['On-device voice input is not available for he-IL.']);
});
it('stop ends once, with no failure', async () => {
  const { s, ends } = run(); await settle(); s.stop(); s.stop();
  expect(ends).toEqual([undefined]);
});
it('a denied microphone ends with a reason', async () => {
  const { ends } = run(); await settle();
  FakeRecognizer.last!.fail('not-allowed'); FakeRecognizer.last!.end();
  expect(ends).toEqual(["Microphone access was denied. Allow it for this page in the browser's site settings."]);
});
it.each(['no-speech', 'aborted'])('%s is not a failure', async code => {
  const { ends } = run(); await settle();
  FakeRecognizer.last!.fail(code); FakeRecognizer.last!.end();
  expect(ends).toEqual([undefined]);
});
it('a failing pack install ends with a reason', async () => {
  FakeRecognizer.availability = 'downloadable';
  FakeRecognizer.install = async () => { throw new Error('boom'); };
  const { ends } = run(); await settle();
  expect(FakeRecognizer.last).toBeUndefined();
  expect(ends).toEqual(['Voice input failed: boom']);
});
it('browserRecognizer needs the on-device API', () => {
  class Old { }
  expect(browserRecognizer({ SpeechRecognition: Old })).toBeUndefined();
  expect(browserRecognizer({ webkitSpeechRecognition: Old })).toBeUndefined();
  expect(browserRecognizer({})).toBeUndefined();
  expect(browserRecognizer({ SpeechRecognition: FakeRecognizer })).toBe(FakeRecognizer);
});
it.each([
  ['fix', 3, 3, 'the test', 'fix the test'],
  ['fix ', 4, 4, 'the test', 'fix the test'],
  ['', 0, 0, 'hello', 'hello'],
  ['ab cd', 2, 2, 'x', 'ab x cd'],
  ['one two three', 4, 7, '2', 'one 2 three'],
  ['abc', 1, 2, '', 'abc'],
])('splice(%j, %i, %i, %j) is %j', (base, a, b, spoken, want) => {
  expect(splice(base, a, b, spoken)).toBe(want);
});
it('failureText', () => {
  expect(failureText('audio-capture', 'en-US')).toBe('No microphone was found.');
  expect(failureText('service-not-allowed', 'en-US')).toBe(failureText('not-allowed', 'en-US'));
  expect(failureText('network', 'en-US')).toBe('Voice input failed: network');
});
it('does not start a recogniser that has no on-device flag', async () => {
  class NoFlag extends FakeRecognizer { constructor() { super(); delete (this as any).processLocally; } }
  const ends: (string | undefined)[] = [];
  listen(NoFlag, 'en-US', { onPhase: () => {}, onText: () => {}, onEnd: f => ends.push(f) }); await settle();
  expect(FakeRecognizer.last!.started).toBe(false);
  expect(ends).toEqual(['Voice input needs Chrome or Edge 139 or later']);
});
