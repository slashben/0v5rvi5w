#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { pack } from './pack-lib.mjs';

try {
  const { tarball, files } = await pack({ repoRoot: fileURLToPath(new URL('..', import.meta.url)), log: console.log });
  console.log(files.map(f => `  ${f}`).join('\n'));
  console.log(tarball);
} catch (err) {
  console.error(`pack: ${err.message}`);
  process.exit(1);
}
