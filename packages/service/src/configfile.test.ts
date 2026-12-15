import { afterEach, beforeEach, expect, test } from 'vitest';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { patchConfigFile } from './configfile.js';

let home: string;
let file: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cfgfile-'));
  file = join(home, '.config', '0v5rvi5w', 'config.json');
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const put = (text: string): void => { mkdirSync(join(home, '.config', '0v5rvi5w'), { recursive: true }); writeFileSync(file, text); };

test('a patch keeps the entries it does not touch', () => {
  put(JSON.stringify({ port: 5000, mine: [1, 2] }));
  expect(patchConfigFile({}, home, raw => { raw.voiceEngine = 'nemotron'; })).toEqual({ ok: true });
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ port: 5000, mine: [1, 2], voiceEngine: 'nemotron' });
});

test('with no file, one is created', () => {
  expect(patchConfigFile({}, home, raw => { raw.a = 1; })).toEqual({ ok: true });
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ a: 1 });
});

test.each(['[1]', '{bad', '"x"', ''])('a file that is not a JSON object (%s) is refused and left alone', text => {
  put(text);
  expect(patchConfigFile({}, home, raw => { raw.a = 1; }))
    .toEqual({ ok: false, reason: 'config.json is not a JSON object; repair it by hand' });
  expect(readFileSync(file, 'utf8')).toBe(text);
});

test('a file behind a link is written where it really is', () => {
  const real = join(home, 'dotfiles.json');
  writeFileSync(real, '{}');
  mkdirSync(join(home, '.config', '0v5rvi5w'), { recursive: true });
  symlinkSync(real, file);
  expect(patchConfigFile({}, home, raw => { raw.a = 1; })).toEqual({ ok: true });
  expect(lstatSync(file).isSymbolicLink()).toBe(true);
  expect(JSON.parse(readFileSync(real, 'utf8'))).toEqual({ a: 1 });
});

test('the file keeps its mode', () => {
  put('{}');
  chmodSync(file, 0o600);
  patchConfigFile({}, home, raw => { raw.a = 1; });
  expect(statSync(file).mode & 0o777).toBe(0o600);
});
