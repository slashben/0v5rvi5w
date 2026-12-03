import { expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { notesFor } from './release-notes.mjs';

const LOG = `# Changelog

Intro text.

## [0.2.0] - 2027-01-05

### Added

- Two.

## [0.1.0] - 2026-12-03

First.

### Known limits

- One.

[0.2.0]: https://example.invalid/0.2.0
`;

test('returns the body of the entry for the version, without its heading', () => {
  expect(notesFor(LOG, '0.2.0')).toBe('### Added\n\n- Two.');
});

test('the last entry stops before the link references', () => {
  expect(notesFor(LOG, '0.1.0')).toBe('First.\n\n### Known limits\n\n- One.');
});

test('a version is matched whole: 0.1.0 is not found in 0.1.01 or 10.1.0', () => {
  expect(notesFor('## [0.1.01] - x\n\nA\n\n## [10.1.0] - y\n\nB\n', '0.1.0')).toBeUndefined();
});

test('no entry, or an empty one, is undefined', () => {
  expect(notesFor(LOG, '0.3.0')).toBeUndefined();
  expect(notesFor('## [0.3.0] - x\n\n## [0.2.0] - y\n\nB\n', '0.3.0')).toBeUndefined();
});

test('CHANGELOG.md has notes for the version in package.json', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const { version } = JSON.parse(readFileSync(`${root}package.json`, 'utf8'));
  const notes = notesFor(readFileSync(`${root}CHANGELOG.md`, 'utf8'), version);
  expect(notes).toBeTruthy();
  expect(notes).toContain('### Known limits');
});
