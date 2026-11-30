import { expect, test } from 'vitest';
import { describeTool } from './describe.js';

test.each([
  ['Bash', {command:'go test ./...', description:'Run tests'}, 'Run tests'],
  ['Bash', {command:'go test ./...'}, 'go test ./...'],
  ['Edit', {file_path:'/a/b/server.ts'}, 'Editing server.ts'],
  ['Read', {file_path:'/a/b/x.md'}, 'Reading x.md'],
  ['Agent', {description:'Verify hooks'}, 'Agent: Verify hooks'],
  ['mcp__easel__chart', {}, 'easel: chart'],
  ['Mystery', undefined, 'Mystery'],
])('%s', (n, i, out) => expect(describeTool(n, i as Record<string, unknown> | undefined)).toBe(out));
test('truncates to 80 chars', () => expect(describeTool('Bash', {command:'x'.repeat(200)})).toHaveLength(80));
test('null or non-object input is treated as empty', () => {
  expect(describeTool('Bash', null as any)).toBe('Bash');
  expect(describeTool('Bash', 'x' as any)).toBe('Bash');
});
test('collapses whitespace runs including newlines', () =>
  expect(describeTool('Bash', {command:'echo a\n  echo b'})).toBe('echo a echo b'));
