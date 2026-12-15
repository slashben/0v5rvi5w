import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

// A uid with no passwd entry (a container started with an arbitrary --user) makes os.userInfo() throw.
vi.mock('node:os', async importOriginal => {
  const real = await importOriginal<typeof import('node:os')>();
  const userInfo = (): never => { throw new Error('ENOENT: no such user'); };
  return { ...real, userInfo, default: { ...real, userInfo } };
});

it('install and uninstall on Linux never look the user up', async () => {
  const { install, uninstall } = await import('./install.js');
  const root = mkdtempSync(join(tmpdir(), 'uid-'));
  try {
    const home = join(root, 'home'); mkdirSync(home);
    const vsix = join(root, 'x.vsix'); writeFileSync(vsix, 'v');
    const config = { configDirs: [], port: 4999, stateDir: join(home, 'state'), dataDir: join(root, 'data'), voiceEngine: 'browser' as const };
    const opts = { platform: 'linux' as const, dryRun: true, home, vsixPath: vsix, tmuxPath: null, exec: async () => ({ stdout: '' }), report: async () => [] };
    await expect(install(config, opts)).resolves.toBeInstanceOf(Array);
    await expect(uninstall(config, opts)).resolves.toBeInstanceOf(Array);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
