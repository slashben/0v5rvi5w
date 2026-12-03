#!/usr/bin/env node
// Prints the CHANGELOG.md entry for a version: the text of the GitHub release.
//   node scripts/release-notes.mjs 0.1.0
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The body of the `## [version]` entry, without its heading; undefined when there is none or it is empty. */
export function notesFor(changelog, version) {
  const lines = changelog.split('\n');
  const start = lines.findIndex(l => l.startsWith(`## [${version}]`));
  if (start < 0) return undefined;
  // The entry ends at the next entry or at the link references that close the file.
  const rest = lines.slice(start + 1);
  const end = rest.findIndex(l => l.startsWith('## ') || /^\[[^\]]+\]: /.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n').trim() || undefined;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const version = process.argv[2];
  const notes = version && notesFor(readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8'), version);
  if (!notes) { console.error(`release-notes: CHANGELOG.md has no entry for ${version ?? '(no version given)'}`); process.exit(1); }
  console.log(notes);
}
