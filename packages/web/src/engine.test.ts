import { expect, it } from 'vitest';
import { pickEngine } from './engine';

it.each([
  ['browser', true, true, 'browser', false],
  ['nemotron', true, true, 'nemotron', false],
  ['browser', false, true, 'nemotron', true],
  ['nemotron', true, false, 'browser', true],
  ['browser', true, false, 'browser', false],
  ['nemotron', false, true, 'nemotron', false],
] as const)('saved %s, browser %s, nemotron %s → %s (fallback %s)', (saved, browser, nemotron, engine, fallback) => {
  expect(pickEngine(saved, { browser, nemotron })).toEqual({ engine, fallback });
});

it.each(['browser', 'nemotron'] as const)('with neither able to run there is no engine (saved %s)', saved => {
  expect(pickEngine(saved, { browser: false, nemotron: false })).toEqual({ fallback: false });
});
