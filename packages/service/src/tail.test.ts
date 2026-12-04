import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assemble } from '@0v5rvi5w/core';
import { MAX_TAIL_BYTES, tailItems } from './tail.js';

let dir: string;
let file: string;
beforeEach(() => { dir = fs.mkdtempSync(join(tmpdir(), 'tail-')); file = join(dir, 't.jsonl'); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

const msg = (i: number, text = `m${i}`) => JSON.stringify({
  type: i % 2 ? 'assistant' : 'user', uuid: `u${i}`, timestamp: new Date(1000 * i).toISOString(),
  message: { content: [{ type: 'text', text }] },
}) + '\n';

test('returns last 30 conversation items of a 200-message file', () => {
  let s = '';
  for (let i = 0; i < 200; i++) s += msg(i);
  fs.writeFileSync(file, s);
  const items = tailItems(file);
  expect(items).toHaveLength(30);
  expect(items[0].text).toBe('m170');
  expect(items[29].text).toBe('m199');
});

test('review focus 4: 50 MB file reads at most MAX_TAIL_BYTES', () => {
  const fd = fs.openSync(file, 'w');
  fs.ftruncateSync(fd, 50 * 1024 * 1024);
  fs.closeSync(fd);
  let s = '\n';
  for (let i = 0; i < 10; i++) s += msg(i);
  fs.appendFileSync(file, s);
  const real = fs.readSync;
  let total = 0;
  vi.spyOn(fs, 'readSync').mockImplementation(((...a: any[]) => {
    const n = (real as any)(...a);
    total += n;
    return n;
  }) as any);
  const items = tailItems(file);
  expect(items).toHaveLength(10);
  expect(total).toBeGreaterThan(0);
  expect(total).toBeLessThanOrEqual(MAX_TAIL_BYTES);
});

test('review focus 2: half-written last line is ignored', () => {
  fs.writeFileSync(file, msg(0) + msg(1) + '{"type":"assistant","uuid":"x","mess');
  const items = tailItems(file);
  expect(items.map(i => i.text)).toEqual(['m0', 'm1']);
});

test('single line longer than the first chunk is still found', () => {
  const big = 'x'.repeat(600 * 1024);
  fs.writeFileSync(file, msg(0) + msg(1, big) + msg(2));
  const items = tailItems(file);
  expect(items.map(i => i.text?.length)).toEqual([2, 600 * 1024, 2]);
});

test('missing file → []', () => {
  expect(tailItems(join(dir, 'nope.jsonl'))).toEqual([]);
});

test('a multi-byte character and a line that span two chunks give the same items as the whole file', () => {
  // Lines of ~100 KB of 'é' and '日本' text, so chunk borders (256 KB, 512 KB, …) fall inside lines and characters.
  const big = (i: number) => msg(i, `${i}:` + 'é日本'.repeat(12_000));
  fs.writeFileSync(file, Array.from({ length: 60 }, (_, i) => big(i)).join(''));
  const whole = assemble(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean));
  const got = tailItems(file, 30);
  expect(got).toEqual(whole.slice(-got.length));
  expect(got.filter(i => i.kind === 'user' || i.kind === 'assistant')).toHaveLength(30);
  expect(JSON.stringify(got)).not.toContain('\uFFFD');
});

test('the bytes already read are not joined again on each step', () => {
  fs.writeFileSync(file, Array.from({ length: 4000 }, (_, i) => msg(i, 'x'.repeat(2000))).join(''));
  const concat = vi.spyOn(Buffer, 'concat');
  tailItems(file, 3000);
  const largest = Math.max(0, ...concat.mock.calls.map(([list]) => list.reduce((n, b) => n + b.length, 0)));
  expect(largest).toBeLessThan(5 * 1024 * 1024); // before, the last join was the whole 8 MB
});
