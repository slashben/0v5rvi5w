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
const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const port = arg('--port') ? Number(arg('--port')) : undefined;

// Ctrl-C must remove the demo at any moment, also while it is still starting. `stop` runs once; a second
// signal during it is ignored so that it can finish.
let stop;
let ending = false;
const end = async code => {
  if (ending) return;
  ending = true;
  if (stop) await stop();
  process.exit(code);
};
process.on('SIGINT', () => void end(130));
process.on('SIGTERM', () => void end(143));

try {
  const demo = await startDemo({ repoRoot, port, log: console.log, onStop: fn => { stop = fn; } });
  if (process.argv.includes('--serve')) console.log(`open ${demo.url} (Ctrl-C to stop)`);
  else {
    const out = join(repoRoot, 'docs', 'images', 'demo.gif');
    let code = 0;
    try {
      const r = await record({ url: demo.url, out, workDir: join(demo.root, 'record'), log: console.log });
      console.log(`${out}: ${r.frames} frames, ${r.seconds.toFixed(1)} s, ${(statSync(out).size / 1e6).toFixed(2)} MB`);
    } catch (err) {
      console.error(err.message);
      code = 1;
    }
    // Copying the frames is a convenience; it must never stand between a failed recording and the clean-up.
    const keep = arg('--keep-frames');
    if (keep) { try { cpSync(join(demo.root, 'record', 'frames'), keep, { recursive: true }); } catch (err) { console.error(`frames not copied: ${err.message}`); } }
    await end(code);
  }
} catch (err) {
  if (!ending) { console.error(err.message); await end(1); }
}
