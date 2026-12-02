# Installable Tarball Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `npm run pack` produces `0v5rvi5w-0.1.0.tgz`, which installs globally and whose `0v5rvi5w install` works with no repo on disk.

**Architecture:** A new `locate.ts` in the service is the only code that knows where the web page, hook scripts, `.vsix`, `cli.js` and version live, for both the packaged layout and the repo layout. A pack script bundles the compiled service and core into one `dist/cli.js` with esbuild, assembles a staging folder and runs `npm pack` on it. A separate check script installs the tarball into a temporary prefix and runs it.

**Tech Stack:** TypeScript (ESM, Node), vitest, esbuild, npm workspaces, plain `.mjs` scripts.

**Spec:** `docs/superpowers/specs/2026-12-02-package-tarball-design.md`

## Global Constraints

- Work in the worktree `.worktrees/package-tarball`, branch `feat/package-tarball`. Never in the main checkout.
- Commits: no `Co-Authored-By`, no AI attribution of any kind. Do not push.
- The repo layout keeps working exactly as today; all existing tests keep passing (`npx vitest run`).
- Packaged package name is `0v5rvi5w`; the repo's service package is `@0v5rvi5w/service`. The layout is told apart by that `name`.
- Launches and the unit keep absolute `node` + absolute `cli.js`. Do not change them to call `0v5rvi5w` by name.
- The tarball's only runtime dependency is `ws`. No `scripts`, no `devDependencies`, no `postinstall`.
- `engines` in the generated `package.json` is `{ "node": ">=20" }`.
- Version everywhere is `0.1.0`.
- Out of scope: tmux lookup, PATH warning, `doctor` (#20); CI (#21); README (#22); tag and release (#23).
- Nothing in this plan starts the real service, installs the real extension, or touches the real home directory. Checks use temporary directories and `--dry-run`.

## Review Focus

- **Invoked through npm's bin symlink:** `<prefix>/bin/0v5rvi5w` must locate the package, not the `bin` folder. Pinned by Task 4 (runs the linked command).
- **Install prefix with a space in the path:** everything still resolves and `install --dry-run` prints the right `.vsix` path. Pinned by Task 4 (the temp prefix is named `pre fix`).
- **Stale files from an earlier pack:** the tarball holds only the intended files. Pinned by Task 4 (allow-list on the file list).
- **Re-running `install` from the package (upgrade):** the unit's `ExecStart` points at the package's `dist/cli.js`. Pinned by Task 2 (unit test with a packaged layout).
- **Damaged package (no `.vsix`):** the error tells the person to reinstall, not to run a repo build command. Pinned by Task 2.

---

### Task 1: `locate.ts`

**Files:**
- Create: `packages/service/src/locate.ts`
- Test: `packages/service/src/locate.test.ts`

**Interfaces:**
- Produces:

```ts
export interface Layout {
  root: string;       // nearest ancestor directory holding a package.json
  packaged: boolean;  // that package.json's name === '0v5rvi5w'
  version: string;    // that package.json's version
  assetsDir: string;  // <root>/assets
  webDir: string;     // <root>/web if it exists, else <root>/../web/dist
  vsixDir: string;    // <root>/extension if it exists, else <root>/../vscode-ext
  cliJs: string;      // <root>/dist/cli.js
}
/** `from` defaults to this module's own directory. Throws if no package.json is found up to the filesystem root. */
export function locate(from?: string): Layout;
```

- [ ] **Step 1: Write the failing tests** in `locate.test.ts`, each building a tree under `mkdtempSync` and removing it afterwards:

```ts
it('repo layout: paths point at sibling packages', () => {
  // <t>/packages/service/package.json {name:'@0v5rvi5w/service',version:'0.1.0'}, <t>/packages/service/dist/install/
  const l = locate(join(t, 'packages/service/dist/install'));
  expect(l).toEqual({
    root: join(t, 'packages/service'), packaged: false, version: '0.1.0',
    assetsDir: join(t, 'packages/service/assets'),
    webDir: join(t, 'packages/web/dist'),
    vsixDir: join(t, 'packages/vscode-ext'),
    cliJs: join(t, 'packages/service/dist/cli.js'),
  });
});
it('packaged layout: everything is inside the package', () => {
  // <t>/pkg/package.json {name:'0v5rvi5w',version:'0.1.0'}, <t>/pkg/dist/, <t>/pkg/web/, <t>/pkg/extension/
  const l = locate(join(t, 'pkg/dist'));
  expect(l).toMatchObject({ root: join(t, 'pkg'), packaged: true, webDir: join(t, 'pkg/web'), vsixDir: join(t, 'pkg/extension'), cliJs: join(t, 'pkg/dist/cli.js') });
});
it('prefers the packaged folders when both exist', () => {
  // repo tree as in the first test, plus packages/service/web/ and packages/service/extension/
  expect(locate(join(t, 'packages/service/src'))).toMatchObject({ webDir: join(t, 'packages/service/web'), vsixDir: join(t, 'packages/service/extension') });
});
it('works from a directory whose path has a space', () => { /* packaged tree under join(t, 'pre fix') */ });
it('with no argument finds this repo\'s service package', () => {
  expect(locate()).toMatchObject({ packaged: false, root: expect.stringMatching(/packages\/service$/) });
});
```

- [ ] **Step 2: Run** `npx vitest run packages/service/src/locate.test.ts` — Expected: FAIL, cannot resolve `./locate.js`.
- [ ] **Step 3: Implement `locate`** per the interface. Read `package.json` with `readFileSync` + `JSON.parse`; no caching.
- [ ] **Step 4: Run** the same command — Expected: 5 passed.
- [ ] **Step 5: Commit** `feat(service): locate package files in packaged and repo layouts`

---

### Task 2: Use `locate` in the installer and the CLI; `--version`

**Files:**
- Modify: `packages/service/src/install/install.ts` (constants at lines 29-33, `findVsix`, the two `.vsix` errors, the unit's `ExecStart`)
- Modify: `packages/service/src/cli.ts` (lines 85 and 89, the command switch and usage line)
- Test: `packages/service/src/install/install.test.ts`

**Interfaces:**
- Consumes: `locate(): Layout` and `Layout` from Task 1.
- Produces: `InstallOpts.layout?: Layout` (default `locate()`), used for the hook assets, the `.vsix` directory, the `.vsix` error wording and the unit's `cli.js`. `vsixPath` and `vsixDir` still override the `.vsix` location.

- [ ] **Step 1: Write the failing tests** in `install.test.ts`. A helper builds a packaged layout under `root`: `pkg/assets/hook.sh` and `ask.sh` copied from `packages/service/assets`, `pkg/extension/0v5rvi5w.vsix`, and a `Layout` object with `packaged: true`, `cliJs: join(pkg, 'dist/cli.js')`.

```ts
it('packaged layout: installs the bundled .vsix and points the unit at the package', async () => {
  await install(config, { home, exec, layout: packaged, nodePath: '/usr/bin/node', tmuxPath: null });
  expect(calls).toContain(`code --install-extension ${join(pkg, 'extension/0v5rvi5w.vsix')}`);
  expect(readFileSync(join(home, '.config/systemd/user/0v5rvi5w.service'), 'utf8'))
    .toContain(`ExecStart="/usr/bin/node" "${join(pkg, 'dist/cli.js')}" serve`);
});
it('packaged layout with no .vsix: says to reinstall and writes nothing', async () => {
  rmSync(join(pkg, 'extension/0v5rvi5w.vsix'));
  const before = tree(root);
  await expect(install(config, { home, exec, layout: packaged })).rejects.toThrow(/reinstall/i);
  await expect(install(config, { home, exec, layout: packaged })).rejects.not.toThrow(/npm run package/);
  expect(tree(root)).toEqual(before);
});
```

- [ ] **Step 2: Run** `npx vitest run packages/service/src/install/install.test.ts` — Expected: the two new tests FAIL (`layout` is ignored: wrong `.vsix` path / wrong message); existing tests pass.
- [ ] **Step 3: Implement in `install.ts`.** Remove `HERE`, `HOOK_ASSET`, `ASK_ASSET`, `VSIX_DIR`, `CLI_JS`; resolve `const layout = opts.layout ?? locate()` inside `install` (and `uninstall` if it uses any of them). Missing-`.vsix` wording, both for "none in the directory" and "path does not exist":
  - repo (`!layout.packaged`): unchanged, including ``Run `npm run package -w packages/vscode-ext` first.``
  - packaged: `The extension package is missing from this 0v5rvi5w install (<path>). Reinstall 0v5rvi5w.`
- [ ] **Step 4: Implement in `cli.ts`.** `serve()` takes `staticDir` from `locate().webDir` and the launcher's `cli` from `locate().cliJs`. Add before the usage branch: `else if (cmd === '--version' || cmd === '-v') console.log(locate().version);`. Usage line becomes `usage: 0v5rvi5w serve | claude [args…] | install [--dry-run] | uninstall [--dry-run] | --version`.
- [ ] **Step 5: Run** `npx vitest run` — Expected: all pass (910 existing + 5 from Task 1 + 2 new), none failing.
- [ ] **Step 6: Run** `npm run build -w packages/core -w packages/service && node packages/service/dist/cli.js --version` — Expected: prints `0.0.0` (the version is raised in Task 3).
- [ ] **Step 7: Commit** `feat(service): installer and CLI find their files through locate; add --version`

---

### Task 3: One version, and `npm run pack`

**Files:**
- Modify: `package.json` (root: `version`, scripts `pack` and `pack:check`, dev dependency `esbuild` at the range `packages/vscode-ext` uses), the four `packages/*/package.json` (`version`), `package-lock.json`, `.gitignore` (add `build` and `*.tgz`)
- Create: `scripts/pack-lib.mjs`, `scripts/pack.mjs`
- Test: `scripts/pack-lib.test.mjs`

**Interfaces:**
- Produces, from `scripts/pack-lib.mjs`:

```js
/** names → versions; returns the names whose version differs from versions.root, sorted. */
export function versionMismatches(versions) {}
/** The tarball's package.json object. */
export function packageJson({ version, wsRange }) {}
/** Paths (relative to the package root) allowed in the tarball besides anything under web/. */
export const FIXED_FILES = ['package.json', 'README.md', 'LICENSE', 'dist/cli.js', 'assets/hook.sh', 'assets/ask.sh', 'extension/0v5rvi5w.vsix'];
/** Runs the whole pack; returns { tarball, files } with files relative to the package root. */
export async function pack({ repoRoot, log }) {}
```

- `scripts/pack.mjs` only calls `pack({ repoRoot, log: console.log })` and prints the tarball path and file list; exit 1 with the message on error.

- [ ] **Step 1: Write the failing tests** in `scripts/pack-lib.test.mjs`:

```js
it('versionMismatches names the packages that differ from the root', () => {
  expect(versionMismatches({ root: '0.1.0', core: '0.1.0', service: '0.1.0', web: '0.0.0', 'vscode-ext': '0.0.2' })).toEqual(['vscode-ext', 'web']);
  expect(versionMismatches({ root: '0.1.0', core: '0.1.0' })).toEqual([]);
});
it('packageJson is exactly the published manifest', () => {
  expect(packageJson({ version: '0.1.0', wsRange: '^8.18.0' })).toEqual({
    name: '0v5rvi5w', version: '0.1.0', type: 'module', license: 'MIT',
    bin: { '0v5rvi5w': 'dist/cli.js' },
    dependencies: { ws: '^8.18.0' },
    engines: { node: '>=20' },
  });
});
it('the repo\'s own versions agree', () => {
  // read root and packages/{core,service,web,vscode-ext}/package.json from the repo
  expect(versionMismatches(read)).toEqual([]);
  expect(read.root).toBe('0.1.0');
});
```

- [ ] **Step 2: Run** `npx vitest run scripts/pack-lib.test.mjs` — Expected: FAIL, cannot resolve `./pack-lib.mjs`.
- [ ] **Step 3: Implement `versionMismatches`, `packageJson`, `FIXED_FILES`.** Run again — Expected: first two pass, third FAILS (root has no version).
- [ ] **Step 4: Set the versions.** Try `npm version 0.1.0 --workspaces --include-workspace-root --no-git-tag-version`. The root and `packages/vscode-ext` are both named `0v5rvi5w`; if npm refuses, edit the five `version` fields by hand. Add `esbuild` to the root dev dependencies, the two scripts (`"pack": "node scripts/pack.mjs"`, `"pack:check": "node scripts/pack-check.mjs"`), the `.gitignore` lines, then `npm install` to refresh the lock file. Run the test — Expected: 3 passed.
- [ ] **Step 5: Implement `pack`** in this order:
  1. read the five versions; throw `Versions differ from the root (<v>): <names>` on mismatch
  2. `npm run build`, then `npm run package -w packages/vscode-ext` (child processes, output inherited, throw on non-zero exit)
  3. remove and recreate `<repoRoot>/build/package`
  4. esbuild JS API: entry `packages/service/dist/cli.js`, `bundle: true`, `platform: 'node'`, `format: 'esm'`, `external: ['ws']`, outfile `build/package/dist/cli.js`; then `chmod 755`. The entry's `#!/usr/bin/env node` line must be the first line of the output.
  5. copy `packages/service/assets/{hook.sh,ask.sh}` → `assets/`, `packages/web/dist` → `web/`, `packages/vscode-ext/0v5rvi5w-<version>.vsix` → `extension/0v5rvi5w.vsix`, root `README.md` and `LICENSE`; write `package.json` from `packageJson` with `wsRange` read from `packages/service/package.json`
  6. `npm pack --pack-destination <repoRoot>` with cwd `build/package`
  7. return the tarball path and the staged file list
- [ ] **Step 6: Run** `npm run pack` — Expected: exit 0, ends with the path `…/0v5rvi5w-0.1.0.tgz` and a file list holding the seven fixed files plus `web/index.html` and `web/assets/…`.
- [ ] **Step 7: Run** `head -1 build/package/dist/cli.js && grep -c "@0v5rvi5w/core" build/package/dist/cli.js; git status --short` — Expected: `#!/usr/bin/env node`; `0` import of core left (a count of 0, or only matches inside comments); `build/` and the `.tgz` do not appear in `git status`.
- [ ] **Step 8: Run** `npx vitest run` — Expected: all pass.
- [ ] **Step 9: Commit** `build: set version 0.1.0 and add npm run pack`

---

### Task 4: `npm run pack:check`

**Files:**
- Create: `scripts/pack-check.mjs`

**Interfaces:**
- Consumes: `pack`, `FIXED_FILES` from `scripts/pack-lib.mjs`.

- [ ] **Step 1: Write `scripts/pack-check.mjs`.** It prints one `ok: …` line per check and exits 1 at the first failure with `FAILED: <what>`. Steps:
  1. `pack(...)`.
  2. `tar -tzf <tarball>`; strip the leading `package/`. Fail unless every `FIXED_FILES` entry and `web/index.html` are present, and every entry is either in `FIXED_FILES` or starts with `web/`.
  3. Create a temp directory; inside it `pre fix/` (the prefix, with a space) and `home/`.
  4. `npm install -g --prefix "<tmp>/pre fix" <tarball>` with the normal environment (it needs the npm cache or network for `ws`).
  5. With `HOME=<tmp>/home` (and `XDG_CONFIG_HOME`, `XDG_STATE_HOME`, `XDG_DATA_HOME` unset), run `"<tmp>/pre fix/bin/0v5rvi5w" --version`. Fail unless stdout trimmed equals the root version.
  6. Same environment: `"<tmp>/pre fix/bin/0v5rvi5w" install --dry-run`. Fail unless exit 0 and stdout contains `would run code --install-extension <tmp>/pre fix/lib/node_modules/0v5rvi5w/extension/0v5rvi5w.vsix`.
  7. Fail unless `<tmp>/home` is still empty.
  8. Remove the temp directory (also on failure).
- [ ] **Step 2: See it fail for the right reason.** Temporarily change the expected version in check 5 to `9.9.9`, run `npm run pack:check` — Expected: exit 1, `FAILED:` line naming the version. Restore it.
- [ ] **Step 3: Run** `npm run pack:check` — Expected: exit 0, an `ok:` line for each of checks 2, 5, 6 and 7.
- [ ] **Step 4: Run** `npx vitest run` — Expected: all pass.
- [ ] **Step 5: Commit** `build: add pack:check, an install test of the tarball in a temporary prefix`
