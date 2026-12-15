# Settings Tab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A third dashboard tab, Settings, that holds theme and "group by workspace" and edits the three
`config.json` settings, applying live what can be applied and asking for `0v5rvi5w install` for the rest.

**Architecture:** A new `Settings` class in the service reads and writes `config.json`, validates a save, updates
the running `Config` object in place and reports "run install" notes from the existing doctor checks. Two routes
expose it. The service's parts read the running `Config` when they work, not a copy from startup. In the web
package a `Settings` component renders the tab; `Board` keeps the theme and group state and passes them down.

**Tech Stack:** TypeScript, Node `http`, Preact, vitest, jsdom, `@testing-library/preact`. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-14-settings-tab-design.md`

## Global Constraints

- Work in the worktree `.worktrees/settings-tab` on branch `feat/settings-tab`. Run commands from its root.
- Commits: plain `git commit -m`, no `Co-Authored-By`, no AI attribution lines. Do not push.
- Test command for the whole project: `npm test`. One known failure is unrelated and machine-dependent:
  `claudePathFor` in `packages/service/src/commands.test.ts`. Name it in reports; do not fix it.
- Build check: `npm run build` must pass at the end of every task that touches types shared across packages.
- No voice, no WebSocket, no restart or install run from the dashboard.
- Storage keys do not change: `0v5rvi5w.theme`, `0v5rvi5w.group`. The inline script in
  `packages/web/index.html` is not touched.
- A save must never leave a half-written `config.json`, lose entries the service does not know, or overwrite a
  file it could not parse.
- Exact texts:
  - port note when saved and running differ: ``running on <running>: run `0v5rvi5w install` to apply``
  - port note when the hook scripts are stale: ``hook scripts are out of date: run `0v5rvi5w install` ``
  - folder note: ``hooks missing: run `0v5rvi5w install` ``
  - unparseable file: `config.json is not a JSON object; repair it by hand`
  - validation reasons: `port must be a whole number from 1 to 65535`, `not an existing folder`,
    `at least one config folder is needed`, `listed twice`
- The running port never changes while the service runs. `Config.port` of the running object is not updated.

## Review Focus

1. A hand-edited `config.json` with entries the service does not know: they are still there after a save.
   (Task 1 test.)
2. `config.json` that does not parse: the save is refused and the file's bytes are unchanged. (Task 1 test.)
3. A folder typed as `~/x/`, `~/x` or `/home/me/x`: treated as the same folder for validation and duplicates.
   (Task 1 test.)
4. The service is unreachable when the tab opens or when Save is pressed: the screen says so and the typed
   values stay in the fields. (Task 4 test.)
5. A browser that already has a stored theme and group choice: both are still in effect after the move.
   (Task 5 test.)

---

### Task 1: `Settings` in the service

**Files:**
- Create: `packages/service/src/settings.ts`
- Test: `packages/service/src/settings.test.ts`
- Modify: `packages/service/src/config.ts` (export the config file path)

**Interfaces:**
- Consumes: `Config`, `loadConfig` from `config.ts`; `Check` from `checks.ts`; `writeAtomic` from
  `install/servicemanager.ts`.
- Produces:

```ts
// config.ts
export function configFile(env?: NodeJS.ProcessEnv, home?: string): string;   // loadConfig uses it

// settings.ts
export interface SettingsValues { defaultWorkspace: string; configDirs: string[]; port: number }  // '' = not set
export interface SettingsNote { field: 'port' | 'configDirs'; dir?: string; text: string }        // dir as shown
export interface SettingsView { values: SettingsValues; runningPort: number; notes: SettingsNote[] }
export type SettingsField = 'port' | 'configDirs' | 'defaultWorkspace' | 'file';
export type SaveResult =
  | { ok: true; view: SettingsView }
  | { ok: false; field: SettingsField; reason: string; dir?: string };
export interface SettingsDeps {
  env: NodeJS.ProcessEnv; home: string;
  /** The service's live configuration; `save` replaces its configDirs and defaultWorkspace. */
  running: Config;
  isDir: (path: string) => boolean;
  hooks: (saved: Config) => Check[];        // checkHooks
  hookScripts: (port: number) => Check;     // checkHookScripts
  onApplied?: () => void;
}
export class Settings {
  constructor(deps: SettingsDeps);
  view(): SettingsView;
  save(body: unknown): SaveResult;
}
```

Rules the tests pin:
- `view().values` come from the file as `loadConfig(env, home)` reads it now, with folders shown in `~` form
  when they are the home folder or under it. `runningPort` is `running.port`.
- Folder identity: expand `~`, then strip trailing slashes (not from `/`). Validation and the duplicate check use
  that form. The file gets the string the caller sent, minus trailing slashes.
- `save` writes `{ ...whatTheFileHad, port, configDirs, defaultWorkspace }`, leaving `defaultWorkspace` out when
  it is `''`, as 2-space JSON with a final newline, through `writeAtomic`.
- A missing file is created. A file that is not a JSON object is refused with field `file`.
- After a successful write: `running.configDirs` and `running.defaultWorkspace` are replaced with the expanded
  values (`defaultWorkspace` deleted when `''`), `running.port` is untouched, `onApplied` is called.
- Notes: one `configDirs` note per failed `hooks` check, `dir` taken from the check id `hooks:<dir>` and shown in
  `~` form; text is the folder note above when the check's `fix` is `0v5rvi5w install`, else the check's `text`.
  One `port` note by the two port rules above; the "differ" rule wins.

- [ ] **Step 1: Write the failing tests** in `settings.test.ts`, on a temporary folder made with `mkdtempSync`
  used as `home` (config file at `<home>/.config/0v5rvi5w/config.json`, `env = {}`), with `hooks` and
  `hookScripts` as stubs returning `ok` unless a test says otherwise:

```ts
it('view shows the defaults when there is no file', …)            // configDirs ['~/.claude','~/.claude-personal'], port 4777, defaultWorkspace ''
it('view shows folders under home in ~ form', …)
it('save writes the three entries and keeps unknown ones', …)     // file had { "voice": {"engine":"x"}, "port": 1 } → voice still there, byte-for-byte value
it('save creates the file and its folder when missing', …)
it('save leaves defaultWorkspace out when it is empty', …)
it('save refuses a file that is not a JSON object and leaves its bytes alone', …)  // '{ broken' and '[]' → field 'file'
it.each([0, 65536, 1.5, '4777', null])('save refuses port %s', …)                  // field 'port', exact reason
it('save refuses a config folder that does not exist, naming it', …)               // field 'configDirs', dir, 'not an existing folder'
it('save refuses a default workspace that does not exist', …)
it('save refuses an empty folder list', …)
it('save treats ~/x, ~/x/ and the absolute path as one folder', …)                 // 'listed twice'
it('save refuses a body of the wrong shape', …)                                    // undefined, {}, configDirs: [1]
it('a refused save writes nothing and changes nothing in the running config', …)
it('save updates the running folders and default workspace, not the running port', …)
it('save calls onApplied once', …)
it('a folder whose hooks check fails gets the folder note', …)
it('a folder whose settings cannot be read gets the check text', …)
it('a saved port other than the running one gets the "running on" note', …)
it('stale hook scripts get their note when the ports agree', …)
```

- [ ] **Step 2: Run** `npx vitest run packages/service/src/settings.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `configFile` in `config.ts` (and use it in `loadConfig`) and `settings.ts` as above.
- [ ] **Step 4: Run** the same command. Expected: PASS. Then `npx vitest run packages/service`. Expected: only
  the known `claudePathFor` failure.
- [ ] **Step 5: Commit** `feat(service): read, check and save the settings`.

### Task 2: Routes

**Files:**
- Modify: `packages/service/src/http.ts` (`ServerDeps`, `route`)
- Modify: `packages/service/package.json` (add the `./settings` types export, like `./launch`)
- Test: `packages/service/src/http.test.ts`

**Interfaces:**
- Consumes: `Settings`, `SettingsView`, `SaveResult` from Task 1.
- Produces: `ServerDeps.settings?: Pick<Settings, 'view' | 'save'>`;
  `GET /api/settings` → 200 `SettingsView`; `POST /api/settings` → 200 `SaveResult`. Without the dep both are 404.
  Web types import from `@0v5rvi5w/service/settings`.

- [ ] **Step 1: Write the failing tests** in a new `describe('settings routes')`, with a stub `settings`:

```ts
it('GET /api/settings answers the view to the dashboard page', …)        // header x-0v5rvi5w: 1 → 200, body equals stub view
it('GET /api/settings without the header is refused', …)                 // 403, view not called
it('POST /api/settings passes the parsed body to save and answers its result', …)   // ctl() headers
it.each([no origin, other origin, no x-0v5rvi5w, text/plain])('POST /api/settings is refused: %s', …)  // 403, save not called
it('POST /api/settings with a body that is not JSON calls save with undefined', …)
it('without the settings dep the routes are 404', …)
it('a hook event for a session the service does not list is dropped', …)  // POST /hook, unknown session_id → 204, no view appears
```

  If an existing test already pins the last line, do not add it; note the existing test's name in the ledger.

- [ ] **Step 2: Run** `npx vitest run packages/service/src/http.test.ts -t "settings routes"`. Expected: FAIL (404).
- [ ] **Step 3: Implement** the two routes next to `/api/health`, GET guarded by the `x-0v5rvi5w` header as the
  workspace routes are, POST by `controlAllowed(req, req.socket.localPort ?? 0)` and read like `/api/resume`.
  Add the export to `package.json`.
- [ ] **Step 4: Run** `npx vitest run packages/service`. Expected: only the known failure.
- [ ] **Step 5: Commit** `feat(service): settings routes`.

### Task 3: The service reads its live configuration

**Files:**
- Modify: `packages/service/src/history.ts` (`History` constructor), `packages/service/src/history.test.ts`
- Modify: `packages/service/src/cli.ts` (`serve`)

**Interfaces:**
- Consumes: `Settings` (Task 1), `ServerDeps.settings` (Task 2), `checkHooks`, `checkHookScripts` from
  `checks.ts`, `locate().assetsDir`.
- Produces: `new History(configDirs: () => string[], home, deps)`.

- [ ] **Step 1: Write the failing test** in `history.test.ts`:

```ts
it('scans the folders that are configured at the time of the scan', () => {
  let dirs = [C];
  const h = new History(() => dirs, '/h', deps);   // files exist under both C and P
  const before = h.scan().length;
  dirs = [C, P];
  expect(h.scan().length).toBeGreaterThan(before);
  dirs = [P];
  expect(h.scan().every(e => /* entry comes from P */)).toBe(true);
});
```

  Change the other constructions in the file to pass a function.

- [ ] **Step 2: Run** `npx vitest run packages/service/src/history.test.ts`. Expected: FAIL (type or behaviour).
- [ ] **Step 3: Implement** the constructor change.
- [ ] **Step 4: Wire `serve()` in `cli.ts`:**
  - `new History(() => config.configDirs, …)`.
  - The `Launcher` env reads the live values: give it `get configDirs() { return config.configDirs; }` and
    `get defaultWorkspace() { return config.defaultWorkspace; }` in place of the two copied fields. `Launcher`
    and its tests do not change.
  - The store's `scan` already reads `config.configDirs` on each call; leave it.
  - Build `new Settings({ env: process.env, home: homedir(), running: config, isDir: p => isDir(p) === 'dir',
    hooks: c => checkHooks(c, homedir()), hookScripts: port => checkHookScripts(port, homedir(), layout.assetsDir),
    onApplied: () => store.refresh() })` and pass it to `createServer` as `settings`.
- [ ] **Step 5: Run** `npm run build` and `npx vitest run packages/service`. Expected: build passes; only the
  known failure.
- [ ] **Step 6: Check by hand** with a throwaway config, never the real one or port 4777:

```bash
T=$(mktemp -d); mkdir -p "$T/.config/0v5rvi5w" "$T/c1" "$T/c2"
echo '{"port":4791,"configDirs":["'"$T"'/c1"],"keep":1}' > "$T/.config/0v5rvi5w/config.json"
XDG_CONFIG_HOME="$T/.config" XDG_STATE_HOME="$T/state" node packages/service/dist/cli.js serve &
curl -s -H 'x-0v5rvi5w: 1' http://127.0.0.1:4791/api/settings
curl -s -X POST -H 'origin: http://127.0.0.1:4791' -H 'x-0v5rvi5w: 1' -H 'content-type: application/json' \
  -d '{"port":4792,"configDirs":["'"$T"'/c1","'"$T"'/c2"],"defaultWorkspace":""}' http://127.0.0.1:4791/api/settings
cat "$T/.config/0v5rvi5w/config.json"; kill %1
```

  Use the service's real start command if it is not `serve` (read `cli.ts`). Expected: the first answer lists
  `c1` and port 4791; the second is `ok: true` with a port note naming 4791; the file has `keep`, port 4792 and
  both folders; the service still answers on 4791.
- [ ] **Step 7: Commit** `feat(service): saved settings apply to the running service`.

### Task 4: The Settings screen

**Files:**
- Create: `packages/web/src/Settings.tsx`, `packages/web/src/Settings.test.tsx`
- Modify: `packages/web/src/api.ts`, `packages/web/src/theme.css`

**Interfaces:**
- Consumes: `SettingsView`, `SettingsValues`, `SaveResult` types from `@0v5rvi5w/service/settings`;
  `THEMES`, `Theme` from `theme.ts`.
- Produces:

```ts
// api.ts
export async function fetchSettings(): Promise<SettingsView | undefined>;   // undefined: unreachable or not ok
export async function saveSettings(v: SettingsValues): Promise<SaveResult>; // unreachable → { ok:false, field:'file', reason:'service unreachable' }

// Settings.tsx
export function Settings(props: { theme: Theme; onTheme: (t: Theme) => void; group: boolean; onGroup: (on: boolean) => void }): JSX.Element;
```

Screen rules the tests pin:
- Two sections with headings `Appearance` and `Service`, and the hints `kept in this browser` and
  `saved to config.json`.
- Theme: a radio group labelled `Theme` with one radio per entry of `THEMES`; choosing one calls `onTheme`.
- Group: a `switch` labelled `Group by workspace`; a click calls `onGroup(!group)`.
- Service fields: text input `Default workspace`; one text input per config folder (label `Config folder <n>`)
  with a `Remove` button each; an `Add folder` button that appends an empty input; number input `Port`; `Save`.
- The view is fetched on mount. While it has not arrived the Service section shows `Loading…`; if the fetch
  fails it shows `Service unreachable` with a `Retry` button.
- `Save` is disabled until a field differs from the fetched values, and while a save is in flight.
- A successful save replaces the fields and notes with the returned view. A refused save shows `reason` in an
  element with `role="alert"` next to the field (`file` → above the Save button; `configDirs` with `dir` → on the
  row whose value equals `dir`, else under the list) and keeps what was typed.
- Notes show next to their field: a `configDirs` note on the row whose value equals `dir`, the `port` note next
  to the port.

- [ ] **Step 1: Write the failing tests** in `Settings.test.tsx`, stubbing `fetch` as the other component tests do:

```ts
it('shows the fetched values', …)
it('choosing a theme calls onTheme with it', …)
it('the group switch calls onGroup with the opposite', …)
it('Save is disabled until something changes', …)
it('Save posts the typed values with the control headers', …)      // X-0v5rvi5w: 1, Content-Type: application/json, body values; port as a number
it('Add folder and Remove change the list that is posted', …)
it('a successful save shows the returned values and notes', …)     // port note text exact, per Global Constraints
it('a folder note shows on its folder row', …)
it('a refused save shows the reason at the field and keeps the typed text', …)
it('an unreachable service on open shows a Retry that fetches again', …)
it('an unreachable service on save shows the reason and keeps the typed text', …)
```

- [ ] **Step 2: Run** `npx vitest run packages/web/src/Settings.test.tsx`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** the two `api.ts` functions and `Settings.tsx`. Add styles to `theme.css` under a
  `.settings` class using the existing custom properties only, so all three themes are covered.
- [ ] **Step 4: Run** `npx vitest run packages/web`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): the Settings screen`.

### Task 5: The tab, the top bar and the documents

**Files:**
- Modify: `packages/web/src/route.ts`, `packages/web/src/route.test.tsx`
- Modify: `packages/web/src/Board.tsx`, `packages/web/src/Board.test.tsx`
- Modify: `README.md`, `CHANGELOG.md`

**Interfaces:**
- Consumes: `Settings` component (Task 4).
- Produces: `Route` gains `{ tab: 'settings' }`; `parseHash('#/settings')` gives it and `formatHash` gives
  `#/settings` back.

- [ ] **Step 1: Write the failing tests.**

`route.test.tsx`:

```ts
it('#/settings is the settings tab, and formats back', …)
it('#/settingsx is the sessions tab', …)
```

`Board.test.tsx` (replace the three theme-button tests and the group-switch tests with these; keep every other
test):

```ts
it('has a Settings tab that shows the settings screen', …)          // click tab → location.hash '#/settings', heading Appearance shown, board and workspaces hidden
it('the top bar has no theme button and no group switch', …)        // on all three tabs
it('choosing a theme in Settings applies and stores it', …)         // dataset.theme, localStorage '0v5rvi5w.theme'
it('a stored theme and group choice are in effect on load', …)      // light + '1' → dataset/aria state on Settings, frames on Sessions
it('turning group on in Settings groups the board', …)              // switch on, go to Sessions, frame labels present, localStorage '0v5rvi5w.group' === '1'
it('only the tab of the current route is selected', …)              // aria-selected on each of the three routes
```

- [ ] **Step 2: Run** `npx vitest run packages/web/src/route.test.tsx packages/web/src/Board.test.tsx`.
  Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** `route.ts`: the new variant. `Board.tsx`: a third tab button `Settings`; the
  Workspaces tab is selected only on the workspaces route and the workspaces view is hidden on the other two;
  render `<Settings …/>` only while the route is settings (so it fetches each time it opens); remove the two
  `label.toggle` elements and `stepTheme`; keep the `theme` and `group` state and their storage writes in
  `Board`. Remove `nextTheme` from `theme.ts` and its test if nothing else uses it. Remove CSS that only the
  removed toggles used.
- [ ] **Step 4: Run** `npm test` and `npm run build`. Expected: only the known failure; build passes.
- [ ] **Step 5: Documents.** `README.md`: the two sentences near lines 257 to 260 now say the settings are on the
  Settings tab; the `config.json` section (near line 349) says the three entries can be edited on the Settings
  tab, which of them need `0v5rvi5w install` afterwards, and the two known limits from the spec. `CHANGELOG.md`
  under `## [Unreleased]`: `### Added` (the Settings tab, editing the config file from it) and `### Changed`
  (theme and group by workspace moved from the top bar to it).
- [ ] **Step 6: Run** `npm test` again (documentation tests). Expected: only the known failure.
- [ ] **Step 7: Commit** `feat(web): Settings tab; theme and grouping move into it` and
  `docs: the Settings tab`.
