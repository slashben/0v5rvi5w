import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { packageJson, repoVersions, versionMismatches } from './pack-lib.mjs';

it('versionMismatches names the packages that differ from the root', () => {
  expect(versionMismatches({ root: '0.1.0', core: '0.1.0', service: '0.1.0', web: '0.0.0', 'vscode-ext': '0.0.2' })).toEqual(['vscode-ext', 'web']);
  expect(versionMismatches({ root: '0.1.0', core: '0.1.0' })).toEqual([]);
});

it('packageJson is exactly the published manifest', () => {
  expect(packageJson({ version: '0.1.0', wsRange: '^8.18.0' })).toEqual({
    name: '0v5rvi5w', version: '0.1.0', type: 'module', license: 'MIT',
    bin: { '0v5rvi5w': 'dist/cli.js' },
    dependencies: { ws: '^8.18.0' },
    engines: { node: '>=18' },
  });
});

it("the repo's own versions agree", () => {
  const read = repoVersions(fileURLToPath(new URL('..', import.meta.url)));
  expect(Object.keys(read).sort()).toEqual(['core', 'root', 'service', 'vscode-ext', 'web']);
  expect(versionMismatches(read)).toEqual([]);
  expect(read.root).toBe(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
});

// A bare `npm pack` at the root would pack the whole repo under the release file name.
it('the root prepack guard refuses a bare npm pack and allows npm run pack', () => {
  const guard = fileURLToPath(new URL('./prepack-guard.mjs', import.meta.url));
  const run = npm_command => spawnSync(process.execPath, [guard], { env: { ...process.env, npm_command }, encoding: 'utf8' });
  const bare = run('pack');
  expect(bare.status).toBe(1);
  expect(bare.stderr).toMatch(/npm run pack/);
  expect(run('run-script').status).toBe(0);
  expect(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts.prepack).toBe('node scripts/prepack-guard.mjs');
});
