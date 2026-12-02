#!/usr/bin/env node
// Packs the tarball, installs it into a temporary prefix and runs the installed command with a
// temporary home. Starts no service and writes nothing outside the temporary directory.
// Needs the npm cache or the network (the package depends on `ws`).
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FIXED_FILES, pack, repoVersions } from './pack-lib.mjs';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const tmp = mkdtempSync(join(tmpdir(), '0v5rvi5w-pack-check-'));

class Failed extends Error {}
const ok = what => console.log(`ok: ${what}`);
const check = (cond, what, detail = '') => {
  if (!cond) throw new Failed(detail ? `${what}\n${detail}` : what);
  ok(what);
};
const run = (cmd, args, env = process.env) => spawnSync(cmd, args, { env, encoding: 'utf8' });

try {
  const { tarball } = await pack({ repoRoot, log: console.log });

  const listing = run('tar', ['-tzf', tarball]);
  if (listing.status !== 0) throw new Failed(`cannot list ${tarball}: ${listing.stderr}`);
  const files = listing.stdout.split('\n').filter(Boolean).map(f => f.replace(/^package\//, ''));
  const missing = [...FIXED_FILES, 'web/index.html'].filter(f => !files.includes(f));
  const extra = files.filter(f => !FIXED_FILES.includes(f) && !f.startsWith('web/'));
  check(missing.length === 0 && extra.length === 0, 'the tarball holds exactly the intended files',
    `missing: ${missing.join(', ') || 'none'}; unexpected: ${extra.join(', ') || 'none'}`);

  const prefix = join(tmp, 'pre fix'); // a space on purpose
  const home = join(tmp, 'home');
  mkdirSync(prefix); mkdirSync(home);
  const inst = run('npm', ['install', '-g', '--prefix', prefix, tarball]);
  if (inst.status !== 0) throw new Failed(`npm install -g failed:\n${inst.stderr}`);

  const env = { ...process.env, HOME: home };
  for (const k of ['XDG_CONFIG_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME', 'CLAUDE_CONFIG_DIR']) delete env[k];
  const bin = join(prefix, 'bin/0v5rvi5w');

  const expected = repoVersions(repoRoot).root;
  const ver = run(bin, ['--version'], env);
  check(ver.status === 0 && ver.stdout.trim() === expected, `the installed command reports version ${expected}`,
    `exit ${ver.status}, stdout: ${ver.stdout.trim()}, stderr: ${(ver.stderr ?? '').trim()}`);

  const vsix = join(prefix, 'lib/node_modules/0v5rvi5w/extension/0v5rvi5w.vsix');
  const dry = run(bin, ['install', '--dry-run'], env);
  check(dry.status === 0 && dry.stdout.includes(`would run code --install-extension ${vsix}`),
    'install --dry-run finds the .vsix inside the installed package',
    `exit ${dry.status}\n${dry.stdout}${dry.stderr ?? ''}`);

  check(readdirSync(home).length === 0, 'the dry run wrote nothing to the home directory', readdirSync(home).join(', '));
  console.log(`pack:check passed: ${tarball}`);
} catch (err) {
  console.error(`FAILED: ${err.message}`);
  process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
