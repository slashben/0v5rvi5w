#!/usr/bin/env node
// usage: node scripts/demo/run.mjs --serve   start the demo board and keep it until Ctrl-C
import { fileURLToPath } from 'node:url';
import { startDemo } from './env.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
try {
  const demo = await startDemo({ repoRoot, log: console.log });
  const end = async () => { await demo.stop(); process.exit(0); };
  process.on('SIGINT', end);
  process.on('SIGTERM', end);
  if (process.argv.includes('--serve')) console.log(`open ${demo.url} (Ctrl-C to stop)`);
  else { console.error('demo: recording is not built yet, use --serve'); await end(); }
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
