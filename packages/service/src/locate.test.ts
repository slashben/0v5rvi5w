import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { locate } from './locate.js';

let t: string;
beforeEach(() => { t = mkdtempSync(join(tmpdir(), 'loc-')); });
afterEach(() => rmSync(t, { recursive: true, force: true }));

const pkgJson = (dir: string, name: string): void => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '0.1.0' }));
};
const repoTree = (): string => {
  const svc = join(t, 'packages/service');
  pkgJson(svc, '@0v5rvi5w/service');
  mkdirSync(join(svc, 'dist/install'), { recursive: true });
  mkdirSync(join(svc, 'src'), { recursive: true });
  return svc;
};
const packagedTree = (base: string): string => {
  const pkg = join(base, 'pkg');
  pkgJson(pkg, '0v5rvi5w');
  for (const d of ['dist', 'web', 'extension']) mkdirSync(join(pkg, d));
  return pkg;
};

describe('locate', () => {
  it('repo layout: paths point at sibling packages', () => {
    repoTree();
    expect(locate(join(t, 'packages/service/dist/install'))).toEqual({
      root: join(t, 'packages/service'), packaged: false, version: '0.1.0',
      assetsDir: join(t, 'packages/service/assets'),
      webDir: join(t, 'packages/web/dist'),
      vsixDir: join(t, 'packages/vscode-ext'),
      cliJs: join(t, 'packages/service/dist/cli.js'),
    });
  });

  it('packaged layout: everything is inside the package', () => {
    const pkg = packagedTree(t);
    expect(locate(join(pkg, 'dist'))).toMatchObject({
      root: pkg, packaged: true, version: '0.1.0', assetsDir: join(pkg, 'assets'),
      webDir: join(pkg, 'web'), vsixDir: join(pkg, 'extension'), cliJs: join(pkg, 'dist/cli.js'),
    });
  });

  it('prefers the packaged folders when both exist', () => {
    const svc = repoTree();
    mkdirSync(join(svc, 'web')); mkdirSync(join(svc, 'extension'));
    expect(locate(join(svc, 'src'))).toMatchObject({ webDir: join(svc, 'web'), vsixDir: join(svc, 'extension') });
  });

  it('works from a directory whose path has a space', () => {
    const pkg = packagedTree(join(t, 'pre fix'));
    expect(locate(join(pkg, 'dist'))).toMatchObject({ root: pkg, packaged: true, webDir: join(pkg, 'web') });
  });

  it("with no argument finds this repo's service package", () => {
    expect(locate()).toMatchObject({ packaged: false, root: expect.stringMatching(/packages\/service$/) });
  });
});
