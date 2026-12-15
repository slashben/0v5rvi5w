import { afterEach, beforeEach, expect, test } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from './config.js';

let home: string;
beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'cfg-')); });
afterEach(() => rmSync(home, { recursive: true, force: true }));

test('defaults when no file exists', () => {
  const c = loadConfig({}, home);
  expect(c.port).toBe(4777);
  expect(c.configDirs).toEqual([join(home, '.claude'), join(home, '.claude-personal')]);
  expect(c.stateDir).toBe(join(home, '.local', 'state', '0v5rvi5w'));
});

test('file overrides port; ~ is expanded; XDG_STATE_HOME sets stateDir', () => {
  mkdirSync(join(home, '.config', '0v5rvi5w'), { recursive: true });
  writeFileSync(join(home, '.config', '0v5rvi5w', 'config.json'),
    JSON.stringify({ port: 5000, configDirs: ['~/.claude-x'] }));
  const c = loadConfig({ XDG_STATE_HOME: join(home, 'st') }, home);
  expect(c.port).toBe(5000);
  expect(c.configDirs).toEqual([join(home, '.claude-x')]);
  expect(c.stateDir).toBe(join(home, 'st', '0v5rvi5w'));
});

test('corrupt config file falls back to defaults', () => {
  mkdirSync(join(home, '.config', '0v5rvi5w'), { recursive: true });
  writeFileSync(join(home, '.config', '0v5rvi5w', 'config.json'), '{oops');
  expect(loadConfig({}, home).port).toBe(4777);
});

test('invalid configured port falls back to 4777', () => {
  mkdirSync(join(home, '.config', '0v5rvi5w'), { recursive: true });
  for (const port of [0, -1, 70000, 1.5, '80']) {
    writeFileSync(join(home, '.config', '0v5rvi5w', 'config.json'), JSON.stringify({ port }));
    expect(loadConfig({}, home).port).toBe(4777);
  }
});

const writeCfg = (obj: unknown) => {
  mkdirSync(join(home, '.config', '0v5rvi5w'), { recursive: true });
  writeFileSync(join(home, '.config', '0v5rvi5w', 'config.json'), JSON.stringify(obj));
};
test('defaultWorkspace is read and ~ is expanded', () => {
  writeCfg({ defaultWorkspace: '~/work' });
  expect(loadConfig({}, home).defaultWorkspace).toBe(join(home, 'work'));
});
test('defaultWorkspace of the wrong type, or missing, is absent', () => {
  writeCfg({ defaultWorkspace: 7 });
  expect('defaultWorkspace' in loadConfig({}, home)).toBe(false);
  writeCfg({});
  expect(loadConfig({}, home).defaultWorkspace).toBeUndefined();
});

const withFile = (body: unknown): void => {
  mkdirSync(join(home, '.config', '0v5rvi5w'), { recursive: true });
  writeFileSync(join(home, '.config', '0v5rvi5w', 'config.json'), JSON.stringify(body));
};

test('voiceEngine is browser unless the file says nemotron', () => {
  expect(loadConfig({}, home).voiceEngine).toBe('browser');
  withFile({ voiceEngine: 'whisper' });
  expect(loadConfig({}, home).voiceEngine).toBe('browser');
  withFile({ voiceEngine: 7 });
  expect(loadConfig({}, home).voiceEngine).toBe('browser');
  withFile({ voiceEngine: 'nemotron' });
  expect(loadConfig({}, home).voiceEngine).toBe('nemotron');
});

test('dataDir is under ~/.local/share unless XDG_DATA_HOME is set', () => {
  expect(loadConfig({}, home).dataDir).toBe(join(home, '.local', 'share', '0v5rvi5w'));
  expect(loadConfig({ XDG_DATA_HOME: join(home, 'd') }, home).dataDir).toBe(join(home, 'd', '0v5rvi5w'));
});
