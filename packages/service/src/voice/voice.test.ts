import { afterEach, beforeEach, expect, test } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type Config } from '../config.js';
import { Installer } from './installer.js';
import { Voice } from './voice.js';

let home: string;
let file: string;
let running: Config;
let installer: Installer;
let log: string[];
let voice: Voice;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'voice-'));
  file = join(home, '.config', '0v5rvi5w', 'config.json');
  mkdirSync(join(home, '.config', '0v5rvi5w'), { recursive: true });
  running = loadConfig({}, home);
  log = [];
  const dir = join(running.dataDir, 'voice');
  installer = new Installer({
    dir, platform: 'linux', arch: 'x64',
    download: async (_p, dest) => { writeFileSync(dest, 'x'); },
    untar: async (_a, into) => { writeFileSync(join(into, 'file'), 'x'); },
    missingTool: () => undefined, freeBytes: () => 5e9, loadCheck: async () => {},
  });
  voice = new Voice({
    env: {}, home, running, installer,
    host: { stop: () => { log.push(`stop (folder ${existsSync(dir) ? 'there' : 'gone'})`); } },
  });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test('the view is the running engine and the installer state', () => {
  expect(voice.view()).toEqual({ engine: 'browser', nemotron: { state: 'absent' } });
});

test('choosing an engine saves it, keeps other entries and applies at once', () => {
  writeFileSync(file, JSON.stringify({ port: 5000, mine: true }));
  expect(voice.setEngine({ engine: 'nemotron' })).toEqual({ ok: true, view: { engine: 'nemotron', nemotron: { state: 'absent' } } });
  expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ port: 5000, mine: true, voiceEngine: 'nemotron' });
  expect(running.voiceEngine).toBe('nemotron');
  voice.setEngine({ engine: 'browser' });
  expect(JSON.parse(readFileSync(file, 'utf8')).voiceEngine).toBe('browser');
});

test.each([{ engine: 'x' }, null, 'nemotron', {}])('an engine that is not one of the two is refused (%j)', body => {
  expect(voice.setEngine(body)).toEqual({ ok: false, reason: 'the engine was not understood' });
  expect(existsSync(file)).toBe(false);
  expect(running.voiceEngine).toBe('browser');
});

test('a config file that cannot be understood is left alone and the engine does not change', () => {
  writeFileSync(file, '{bad');
  expect(voice.setEngine({ engine: 'nemotron' })).toEqual({ ok: false, reason: 'config.json is not a JSON object; repair it by hand' });
  expect(readFileSync(file, 'utf8')).toBe('{bad');
  expect(voice.view().engine).toBe('browser');
});

test('add starts the installer and answers the state at once', async () => {
  const r = voice.add();
  expect(r.ok && r.view.nemotron.state).toBe('adding');
  await installer.settled();
  expect(voice.view().nemotron.state).toBe('installed');
});

test('remove stops the decoder before the folder goes', async () => {
  voice.add();
  await installer.settled();
  const r = await voice.remove();
  expect(log).toEqual(['stop (folder there)']);
  expect(r).toEqual({ ok: true, view: { engine: 'browser', nemotron: { state: 'absent' } } });
});

test('cancel ends an add with nothing installed', async () => {
  voice.add();
  const r = await voice.cancel();
  expect(r.ok && r.view.nemotron.state).toBe('absent');
});
