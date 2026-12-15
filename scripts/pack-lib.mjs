// Builds the installable tarball: one folder with the bundled CLI, the hook scripts, the web page
// and the .vsix, packed by npm. See docs/superpowers/specs/2026-12-02-package-tarball-design.md.
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const WORKSPACES = ['core', 'service', 'web', 'vscode-ext'];

/** Paths (relative to the package root) allowed in the tarball besides anything under web/. */
export const FIXED_FILES = ['package.json', 'README.md', 'LICENSE', 'dist/cli.js', 'dist/voice/decoder.js', 'assets/hook.sh', 'assets/ask.sh', 'extension/0v5rvi5w.vsix'];

const readJson = file => JSON.parse(readFileSync(file, 'utf8'));

/** The version of the root and of each workspace, by short name. */
export function repoVersions(repoRoot) {
  const versions = { root: readJson(join(repoRoot, 'package.json')).version };
  for (const w of WORKSPACES) versions[w] = readJson(join(repoRoot, 'packages', w, 'package.json')).version;
  return versions;
}

/** Names whose version differs from `versions.root`, sorted. */
export function versionMismatches(versions) {
  return Object.keys(versions).filter(name => name !== 'root' && versions[name] !== versions.root).sort();
}

/** The tarball's package.json. */
export function packageJson({ version, wsRange }) {
  return {
    name: '0v5rvi5w', version, type: 'module', license: 'MIT',
    bin: { '0v5rvi5w': 'dist/cli.js' },
    dependencies: { ws: wsRange },
    engines: { node: '>=18' },
  };
}

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, stdio: ['ignore', 'inherit', 'inherit'] });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed`);
}

const filesUnder = (dir, prefix = '') => readdirSync(dir, { withFileTypes: true })
  .flatMap(e => (e.isDirectory() ? filesUnder(join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}`]));

/** Runs the whole pack; returns the tarball path and the packed files relative to the package root. */
export async function pack({ repoRoot, log = () => {} }) {
  const versions = repoVersions(repoRoot);
  const off = versionMismatches(versions);
  if (!versions.root) throw new Error('The root package.json has no version');
  if (off.length) throw new Error(`Versions differ from the root (${versions.root}): ${off.join(', ')}`);
  const version = versions.root;

  log('building…');
  run('npm', ['run', 'build'], repoRoot);
  run('npm', ['run', 'package', '-w', 'packages/vscode-ext'], repoRoot);

  const stage = join(repoRoot, 'build/package');
  rmSync(stage, { recursive: true, force: true });
  for (const d of ['dist', 'assets', 'extension']) mkdirSync(join(stage, d), { recursive: true });

  log('bundling…');
  const { build } = await import('esbuild');
  await build({
    entryPoints: [join(repoRoot, 'packages/service/dist/cli.js')],
    bundle: true, platform: 'node', format: 'esm', target: 'node20', external: ['ws'],
    outfile: join(stage, 'dist/cli.js'), logLevel: 'warning',
  });
  chmodSync(join(stage, 'dist/cli.js'), 0o755);
  // The dictation decoder runs as a child of the service, so it is a file of its own, where cli.js looks for it.
  await build({
    entryPoints: [join(repoRoot, 'packages/service/dist/voice/decoder.js')],
    bundle: true, platform: 'node', format: 'esm', target: 'node20',
    outfile: join(stage, 'dist/voice/decoder.js'), logLevel: 'warning',
  });

  for (const f of ['hook.sh', 'ask.sh']) cpSync(join(repoRoot, 'packages/service/assets', f), join(stage, 'assets', f));
  cpSync(join(repoRoot, 'packages/web/dist'), join(stage, 'web'), { recursive: true });
  cpSync(join(repoRoot, `packages/vscode-ext/0v5rvi5w-${version}.vsix`), join(stage, 'extension/0v5rvi5w.vsix'));
  for (const f of ['README.md', 'LICENSE']) cpSync(join(repoRoot, f), join(stage, f));
  const wsRange = readJson(join(repoRoot, 'packages/service/package.json')).dependencies.ws;
  writeFileSync(join(stage, 'package.json'), JSON.stringify(packageJson({ version, wsRange }), null, 2) + '\n');

  run('npm', ['pack', '--pack-destination', repoRoot], stage);
  return { tarball: join(repoRoot, `0v5rvi5w-${version}.tgz`), files: filesUnder(stage).sort() };
}
