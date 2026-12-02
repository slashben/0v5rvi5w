#!/usr/bin/env node
// usage: node scripts/demo/run.mjs           record docs/images/demo.gif (needs google-chrome and ffmpeg)
//        node scripts/demo/run.mjs --serve   start the demo board and keep it until Ctrl-C
//        --keep-frames <dir>                 also copy the recorded frames there
import { fileURLToPath } from 'node:url';
import { cpSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { startDemo } from './env.mjs';
import { record } from './record.mjs';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
try {
  const demo = await startDemo({ repoRoot, log: console.log });
  const end = async () => { await demo.stop(); process.exit(0); };
  process.on('SIGINT', end);
  process.on('SIGTERM', end);
  if (process.argv.includes('--serve')) console.log(`open ${demo.url} (Ctrl-C to stop)`);
  else {
    const out = join(repoRoot, 'docs', 'images', 'demo.gif');
    try {
      const r = await record({ url: demo.url, out, workDir: join(demo.root, 'record'), log: console.log });
      console.log(`${out}: ${r.frames} frames, ${r.seconds.toFixed(1)} s, ${(statSync(out).size / 1e6).toFixed(2)} MB`);
    } catch (err) {
      console.error(err.message);
      process.exitCode = 1;
    } finally {
      const keep = process.argv.indexOf('--keep-frames');
      if (keep > 0) cpSync(join(demo.root, 'record', 'frames'), process.argv[keep + 1], { recursive: true });
      await demo.stop();
    }
    process.exit();
  }
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
