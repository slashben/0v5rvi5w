import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Name of the installed package; the repo's service package is `@0v5rvi5w/service`. */
const PACKAGED_NAME = '0v5rvi5w';

/**
 * Where this program's files are. Two layouts exist: the installed package (everything inside one
 * folder) and the repo checkout (the web page and the .vsix live in sibling workspaces).
 */
export interface Layout {
  /** Nearest ancestor directory holding a package.json. */
  root: string;
  /** True when running from the installed package rather than a repo checkout. */
  packaged: boolean;
  version: string;
  assetsDir: string;
  webDir: string;
  vsixDir: string;
  cliJs: string;
}

/** `from` defaults to this module's own directory. Throws if no package.json is found above it. */
export function locate(from: string = dirname(fileURLToPath(import.meta.url))): Layout {
  let root = resolve(from);
  while (!existsSync(join(root, 'package.json'))) {
    const up = dirname(root);
    if (up === root) throw new Error(`No package.json found above ${from}`);
    root = up;
  }
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { name?: string; version?: string };
  const inside = (name: string, repo: string): string => (existsSync(join(root, name)) ? join(root, name) : resolve(root, repo));
  return {
    root,
    packaged: pkg.name === PACKAGED_NAME,
    version: pkg.version ?? '0.0.0',
    assetsDir: join(root, 'assets'),
    webDir: inside('web', '../web/dist'),
    vsixDir: inside('extension', '../vscode-ext'),
    cliJs: join(root, 'dist/cli.js'),
  };
}
