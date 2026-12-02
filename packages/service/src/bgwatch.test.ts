import { afterEach, beforeEach, expect, test } from 'vitest';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { endedIds, mtimeOf, readAppended, sizeOf } from './bgwatch.js';

let dir: string;
let f: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'bgwatch-')); f = join(dir, 't.jsonl'); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const line = (op: string, content: string) => JSON.stringify({ type: 'queue-operation', operation: op, content });
const NOTE = (id: string, status?: string) => `<task-notification>\n<task-id>${id}</task-id>\n${status ? `<status>${status}</status>\n` : ''}</task-notification>`;

test('endedIds: enqueued notifications with a status', () => {
  expect(endedIds([
    line('enqueue', NOTE('a1', 'completed')), line('remove', NOTE('a1', 'completed')),
    line('enqueue', NOTE('m1')),                                  // monitor event
    line('enqueue', NOTE('b2', 'failed')),
    JSON.stringify({ type: 'user', message: { content: NOTE('zz', 'completed') } }),
    'not json', '',
  ])).toEqual(['a1', 'b2']);
});
test('readAppended: only what was added since the offset', () => {
  writeFileSync(f, 'one\ntwo\n');
  expect(readAppended(f, 0)).toEqual({ lines: ['one', 'two'], offset: 8 });
  appendFileSync(f, 'three\n');
  expect(readAppended(f, 8)).toEqual({ lines: ['three'], offset: 14 });
  expect(readAppended(f, 14)).toEqual({ lines: [], offset: 14 });
});
test('review focus 3: a partial last line waits for its newline', () => {
  writeFileSync(f, 'one\ntw');
  expect(readAppended(f, 0)).toEqual({ lines: ['one'], offset: 4 });
  appendFileSync(f, 'o\n');
  expect(readAppended(f, 4)).toEqual({ lines: ['two'], offset: 8 });
});
test('review focus 3: a multi-byte character split by the read boundary is not broken', () => {
  writeFileSync(f, 'é\n');
  expect(readAppended(f, 0)).toEqual({ lines: ['é'], offset: 3 });
});
test('review focus 4: a shorter or missing file restarts the offset', () => {
  writeFileSync(f, 'ab\n');
  expect(readAppended(f, 500)).toEqual({ lines: [], offset: 3 });
  expect(readAppended(join(dir, 'missing'), 500)).toEqual({ lines: [], offset: 0 });
});
test('sizeOf and mtimeOf give 0 for a missing file', () => {
  writeFileSync(f, 'abc');
  expect(sizeOf(f)).toBe(3);
  expect(mtimeOf(f)).toBeGreaterThan(0);
  expect(sizeOf(join(dir, 'missing'))).toBe(0);
  expect(mtimeOf(join(dir, 'missing'))).toBe(0);
});
