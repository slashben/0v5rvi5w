import { expect, test } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assemble } from '../../packages/core/src/transcript.ts';
import { scanRegistry } from '../../packages/service/src/registry.ts';
import { registryEntry, transcriptPath, userLine, assistantLine, toolResultLine, hookPayload, SESSIONS, STEPS } from './lib.mjs';

test('a registry entry is one the service accepts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'demo-'));
  mkdirSync(join(dir, 'sessions'));
  writeFileSync(join(dir, 'sessions', '42.json'), JSON.stringify(registryEntry({ pid: 42, procStart: '7', sessionId: 's1', cwd: '/h/demo/webshop', name: 'checkout' })));
  expect(scanRegistry([dir], () => '7')).toMatchObject([{ pid: 42, sessionId: 's1', name: 'checkout', cwd: '/h/demo/webshop', kind: 'interactive' }]);
});
test('a registry entry carries the status it is given, idle when none', () => {
  expect(registryEntry({ pid: 1, procStart: '1', sessionId: 's', cwd: '/w', name: 'n' }).status).toBe('idle');
  expect(registryEntry({ pid: 1, procStart: '1', sessionId: 's', cwd: '/w', name: 'n', status: 'busy' }).status).toBe('busy');
});
test('transcript lines parse into a prompt, text, a tool and its result', () => {
  const items = assemble([
    userLine('Add a discount field', 1000),
    assistantLine({ text: 'On it', tools: [{ id: 't1', name: 'Bash', input: { command: 'npm test' } }], model: 'claude-sonnet-5-5' }, 2000),
    toolResultLine('t1', '12 passed', 3000)]);
  expect(items.map(i => i.kind)).toEqual(['user', 'assistant', 'tool']);
  expect(items[1].model).toBe('claude-sonnet-5-5');
  expect(items[2].tool).toMatchObject({ name: 'Bash', result: '12 passed' });
});
test('transcriptPath is under projects and ends with the session id', () =>
  expect(transcriptPath('/c', '/h/demo/web.shop', 's1')).toBe('/c/projects/-h-demo-web-shop/s1.jsonl'));
test('hookPayload carries what the service requires', () =>
  expect(hookPayload('Stop', { sessionId: 's1', cwd: '/w', transcriptPath: '/t' }, { last_assistant_message: 'Done' }))
    .toEqual({ session_id: 's1', hook_event_name: 'Stop', cwd: '/w', transcript_path: '/t', last_assistant_message: 'Done' }));
test('the scenario names only invented folders and every session has steps', () => {
  expect(SESSIONS).toHaveLength(5);
  for (const s of SESSIONS) { expect(s.folder).toMatch(/^demo\//); expect(Array.isArray(STEPS[s.key])).toBe(true); }
  expect(SESSIONS.filter(s => STEPS[s.key].some(st => st.onPrompt))).toHaveLength(1);
  expect(JSON.stringify([SESSIONS, STEPS])).not.toMatch(/ben|\/home\/|\/tmp\//i);
});
