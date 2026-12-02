# Package the project as one installable tarball (issue #19)

## Intent

Today the only install is: clone the repo, build it, run
`node packages/service/dist/cli.js install`. The systemd unit then runs the
service out of that checkout, so the checkout has to stay on disk.

For the first release (milestone v0.1.0) the install is two lines, with no
clone and no build:

```
npm install -g https://github.com/slashben/0v5rvi5w/releases/download/v0.1.0/0v5rvi5w-0.1.0.tgz
0v5rvi5w install
```

The VS Code extension is not published to the marketplace. It travels inside
the tarball as a `.vsix` and `install` installs it with
`code --install-extension`, as it does today. Service and extension therefore
always have the same version.

## Goals

- `npm run pack` at the repo root produces `0v5rvi5w-<version>.tgz`.
- Installing that tarball globally gives a working `0v5rvi5w` command whose
  `install` sets up hooks, extension and systemd unit with no repo present.
- Running from a repo checkout keeps working exactly as today (development,
  and Ben's own laptop until he switches).
- One version number for everything, visible with `0v5rvi5w --version`.

## Non-goals

- Publishing to the npm registry or the VS Code marketplace, a `.deb`, a
  single binary. (Decided against for now; reasons are in the issue.)
- tmux lookup, install warnings, PATH warning, `doctor` command: issue #20.
- Clean-machine proof and CI: issue #21. README rewrite: issue #22.
  Tagging and the GitHub release: issue #23.
- Automatic upgrade. No npm `postinstall` script: it would touch systemd and
  VS Code during an npm install, possibly under `sudo`.

## Anti-goals

- The packaged layout must not break the repo layout, and the 910 existing
  tests keep passing unchanged in meaning.
- Nothing from the workspaces' `node_modules`, sources, tests or old `.vsix`
  files ends up in the tarball.

## Approaches

1. **Staging folder (chosen by Ben).** A pack script builds everything,
   assembles a clean folder and runs `npm pack` on it. Workspaces stay as
   they are.
2. **Publish `packages/service` itself.** Rename it to `0v5rvi5w`, copy the
   web build and `.vsix` into it, whitelist with `files`. One less script,
   but other packages' build output lands inside the service package, and its
   `exports` and its dependency on core need reworking for the other
   workspaces.
3. **Publish the repo root with bundled workspaces.** Rejected early: drags
   the workspace structure and dev dependencies into the install.

Approach 1 was picked because it leaves the development layout alone and
makes the tarball contents explicit.

## Design

### Tarball layout

```
package/
  package.json          generated
  README.md  LICENSE    copied from the repo root
  dist/cli.js           service + core, one esbuild bundle, shebang kept
  assets/hook.sh  assets/ask.sh
  web/                  contents of packages/web/dist
  extension/0v5rvi5w.vsix
```

Generated `package.json`:

- `name`: `0v5rvi5w`, `version`: the repo version, `type`: `module`,
  `license`: `MIT`
- `bin`: `{ "0v5rvi5w": "dist/cli.js" }`
- `dependencies`: `ws` only, with the range copied from
  `packages/service/package.json`
- `engines`: `{ "node": ">=20" }` (my call; #21 tests the real minimum and may
  change it)
- no `scripts`, no `devDependencies`

The bundle is ESM for Node, with `ws` left external. Core is bundled in, so
`@0v5rvi5w/core` is not a runtime dependency.

### Finding files at run time

One new module in the service, `src/locate.ts`, is the only place that knows
about layouts. It finds the **package root** by walking up from its own file
to the nearest directory with a `package.json`. That is `packages/service` in
the repo (from `src/` or `dist/`) and the installed package folder in a
global install. From the root:

| What | Packaged | Repo fallback |
|------|----------|---------------|
| hook scripts | `<root>/assets/` | same |
| web page | `<root>/web/` | `<root>/../web/dist/` |
| `.vsix` | `<root>/extension/*.vsix` | newest in `<root>/../vscode-ext/` |
| `cli.js` for the unit | `<root>/dist/cli.js` | same |
| version | `<root>/package.json` | same |

Packaged is tried first; the repo path is used when the packaged one does not
exist. `cli.ts` and `install/install.ts` take their paths from this module
instead of computing them from `import.meta.url`. The existing `vsixPath` /
`vsixDir` test overrides stay.

When no `.vsix` is found, the error says how to fix it for the layout in use:
in a repo, "run `npm run package -w packages/vscode-ext`"; in a package,
that the package is damaged and should be reinstalled. The layout is told
apart by the `name` in the root's `package.json`: `0v5rvi5w` is the package,
`@0v5rvi5w/service` is the repo.

### Launches and the unit

No change in behaviour. "New session", "Resume…" and the wrapper already run
absolute `node` + absolute `cli.js` (`launch.ts`), and the unit's `ExecStart`
is absolute too. This is kept, deliberately differing from the issue text
("call `0v5rvi5w` by name"): the service runs under systemd, which does not
have the shell's PATH. With the located `cli.js`, both now point into the
installed package. In a global install that path
(`<prefix>/lib/node_modules/0v5rvi5w/dist/cli.js`) is the same after an
upgrade.

### Version

- The root `package.json` gets a `version`. All four workspaces and the root
  carry the same value, `0.1.0`, set with npm's own
  `npm version <v> --workspaces --include-workspace-root --no-git-tag-version`.
  The repo root and `packages/vscode-ext` are both named `0v5rvi5w`; if that
  command trips on the duplicate name, set the five versions by hand.
- `npm run pack` refuses to run if they differ, naming the ones that do.
- `0v5rvi5w --version` (and `-v`) prints the version from the package root's
  `package.json`. The usage line mentions it.

### The pack script

`scripts/pack.mjs`, run by `npm run pack` at the root:

1. check the versions agree
2. `npm run build`, then `npm run package -w packages/vscode-ext`
3. empty and recreate the staging folder `build/package/`
4. bundle the compiled `packages/service/dist/cli.js` to `dist/cli.js`
5. copy assets, web build, the `.vsix` just built (as
   `extension/0v5rvi5w.vsix`), README, LICENSE; write `package.json`
6. `npm pack` in the staging folder, tarball to the repo root
7. print the tarball path and its file list

esbuild becomes a root dev dependency (it is already one of the extension's).
`build/` and `*.tgz` are added to `.gitignore` as part of this work.

### Upgrade and removal

- Upgrade: `npm install -g <new tarball>`, then `0v5rvi5w install` again.
  The second step restarts the service and installs the new `.vsix`;
  `install` is already safe to repeat.
- Removal: `0v5rvi5w uninstall` first, then `npm uninstall -g 0v5rvi5w`.
- Both are recorded here for #22 to document; this issue adds no code for
  them beyond `--version`.

### Checks

- Unit tests for `locate.ts` against temporary directory trees: packaged
  layout, repo layout, packaged preferred when both exist, missing `.vsix`
  message per layout.
- Existing install tests keep passing through the overrides.
- `npm run pack:check` (not part of `npm test`, because it builds and needs
  the npm cache or network for `ws`): packs, asserts the tarball's file list
  is exactly the layout above, installs it with
  `npm install -g --prefix <temp dir>`, then with a temporary `HOME` runs
  `<temp>/bin/0v5rvi5w --version` (expects the repo version) and
  `<temp>/bin/0v5rvi5w install --dry-run` (expects exit 0 and the `.vsix`
  path inside the temp prefix). It starts no service and touches nothing
  outside the temp directories.

## Left to the builder

- esbuild options beyond "ESM, Node platform, `ws` external, shebang kept".
- The exact shape of `locate.ts`'s exports and how tests inject a root.
- Whether `pack.mjs` shares code with `pack:check` or they are two files.

## Calls made by Claude, for Ben to check

- Keep absolute `node` + `cli.js` for launches instead of calling
  `0v5rvi5w` by name.
- `ws` stays a normal dependency rather than being bundled (bundling `ws`
  into ESM has known rough edges with its optional native add-ons).
- `engines` is `>=20` for now.
- The `.vsix` has a fixed name inside the tarball.
- Versions are kept equal with `npm version --workspaces`, and the pack
  script only checks them.
- `pack:check` is a separate command, not part of `npm test`.
