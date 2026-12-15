# Restore Last Sessions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The service remembers open sessions that were not ended on purpose; when the board is empty, the page offers to resume them all.

**Architecture:** A persisted `RestoreList` in the service, fed by the store's change events (add/refresh), the hook path (`SessionEnd` removal) and the Quit route. Two routes expose it (`GET /api/restore`, `POST /api/restore/forget`). A new `RestoreSessions` dialog, opened by the board when it is empty, drives the restore by calling the existing `POST /api/resume` once per ticked session.

**Tech Stack:** TypeScript, Node `http`, Preact, Vitest (+ @testing-library/preact, jsdom).

**Spec:** `docs/superpowers/specs/2026-12-15-restore-sessions-design.md`

## Global Constraints

- Nothing platform-specific in keeping the list or deciding when to ask (no boot IDs, no OS shutdown hooks).
- List file: `<stateDir>/restore.json`, shape `{ "sessions": [{ "sessionId": string, "lastSeenAt": number }] }`, mode 0600, written via temp file + rename (as `SeenFile.flush`). Missing or corrupt → empty list.
- Entries whose `lastSeenAt` is more than 7 days old are dropped (`RESTORE_MAX_AGE_MS = 7 * 86_400_000`).
- `lastSeenAt` refreshed at most once a minute per session (`SEEN_REFRESH_MS = 60_000`).
- `SessionEnd` removes the entry when `reason` is a non-empty string other than `other`; `other` or missing keeps it.
- The browser sends only session IDs. Restore uses the existing `POST /api/resume` with `{ sessionId, model: '' }`.
- `POST /api/restore/forget` is behind `controlAllowed`, like `/api/resume`.
- Dialog opens only when the board has no sessions and at least one entry is restorable. It re-checks every time the board becomes empty (not only on page load).
- "Not now" / Esc / click outside forgets every listed entry. "Restore" forgets unticked and unrestorable entries; failed ones stay.
- Restore order: newest `lastActive` first, one at a time, each awaited.

## Review Focus

1. **A session ended with `/exit` re-added before its process is gone.** The registry scan can still list the process for a moment after `SessionEnd`; the store re-adds it and `observe` would put it back on the list. Expected: not re-added. `RestoreList` remembers IDs ended in the last 30 s (`REENTRY_GRACE_MS = 30_000`, in memory) and `observe` skips them. A later resume of the same ID (after the grace) is added normally. Test in Task 1.
2. **`SessionEnd` for a session the store no longer tracks** (spool replay after a service restart, or a store that already dropped it). Expected: still removed, keyed on the payload's `session_id`, independent of `resolveKey`. Test in Task 3.
3. **Service start with a corrupt or foreign-shaped `restore.json`.** Expected: an empty list, no crash, and the next write replaces the file. Test in Task 1.
4. **The board's initial empty state before the first event arrives.** `views` starts as `[]`; asking then would prompt on every page load. Expected: no fetch until the first `sessions` event. Test in Task 5.
5. **Double click on "Restore N".** Expected: one pass only (ref guard as in `ResumeSession`). Test in Task 4.

---

### Task 1: `RestoreList`, the persisted list

**Files:**
- Create: `packages/service/src/restorelist.ts`
- Test: `packages/service/src/restorelist.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const RESTORE_MAX_AGE_MS: number;   // 7 days
  export const SEEN_REFRESH_MS: number;      // 60 s
  export const REENTRY_GRACE_MS: number;     // 30 s
  export interface RestoreEntry { sessionId: string; lastSeenAt: number }
  export class RestoreList {
    constructor(path: string, now: () => number);
    /** Running session IDs, called on every store change: adds new ones, refreshes lastSeenAt (throttled). Writes only if something changed. */
    observe(sessionIds: string[]): void;
    /** A SessionEnd hook: removes when `reason` is a non-empty string other than 'other'. */
    ended(sessionId: string, reason: unknown): void;
    /** Removes unconditionally (panel Quit, the forget route); also starts the re-entry grace. */
    remove(sessionIds: string[]): void;
    /** Entries not older than RESTORE_MAX_AGE_MS; drops expired ones (and writes) as a side effect. */
    entries(): RestoreEntry[];
  }
  ```

- [ ] **Step 1: Write the failing tests** (temp dir per test, a mutable `now`)
  - `adds a new session once`: `observe(['a'])` twice → `entries()` is `[{ sessionId: 'a', lastSeenAt: t0 }]`.
  - `refreshes lastSeenAt at most once a minute`: observe at t0, t0+59_000 → still t0; at t0+60_000 → t0+60_000.
  - `keeps sessions that stop being observed`: `observe(['a'])` then `observe([])` → `a` still listed.
  - `ended removes for deliberate reasons`: each of `'prompt_input_exit'`, `'clear'`, `'logout'`, `'resume'` removes.
  - `ended keeps for other or no reason`: `'other'`, `undefined`, `''`, `42` keep.
  - `does not re-add an ID within 30 s of its end`: `ended('a','prompt_input_exit')` at t0; `observe(['a'])` at t0+29_000 → absent; at t0+31_000 → present.
  - `remove drops the named IDs only`.
  - `drops entries older than 7 days`: lastSeenAt t0, `now` = t0 + 7*86_400_000 + 1 → `entries()` is `[]`, and the file no longer holds it.
  - `persists and reloads`: a second `RestoreList` on the same path returns the same entries; file mode is `0o600`.
  - `missing, corrupt or wrong-shaped file is an empty list`: `'{'`, `'[]'`, `'{"sessions":[{"sessionId":1}]}'` → `[]`; a following `observe(['a'])` writes a valid file.
  - `observe without changes does not write`: spy on file mtime or inject a write counter (builder's choice).

- [ ] **Step 2: Run to verify they fail**
  Run: `npx vitest run packages/service/src/restorelist.test.ts` — Expected: FAIL (module not found).

- [ ] **Step 3: Implement `RestoreList` in `restorelist.ts`**
  Store a `Map<string, number>`; load in the constructor keeping only items with a string `sessionId` and a finite numeric `lastSeenAt`; flush exactly like `SeenFile.flush` (best effort, 0600, tmp + rename). The grace map (`sessionId → endedAt`) is in memory only.

- [ ] **Step 4: Run to verify they pass** — same command, Expected: PASS.

- [ ] **Step 5: Commit** — `feat(service): RestoreList keeps sessions to restore`

---

### Task 2: `History.restoreRows`, the joined view of the list

**Files:**
- Modify: `packages/service/src/history.ts` (add type + method next to `list`/`find`)
- Test: `packages/service/src/history.test.ts`

**Interfaces:**
- Consumes: `RestoreEntry` (Task 1) is not imported; the method takes plain IDs.
- Produces:
  ```ts
  export interface RestoreRow {
    sessionId: string; restorable: boolean; reason?: string;   // reason only when !restorable
    cwd?: string; configDir?: string; name?: string; title?: string; lastPrompt?: string; lastActive?: number;
  }
  export interface RestoreView { sessions: RestoreRow[]; home: string }
  // History:
  restoreRows(sessionIds: string[], running: Set<string>): RestoreView;
  ```

- [ ] **Step 1: Write the failing tests** (reuse the file's fake `HistoryDeps`)
  - `running IDs are left out`.
  - `a scanned session with an existing folder is restorable, with cwd, configDir, name, title, lastPrompt, lastActive` (labels clipped as in `list`: same `MAX_LABEL`/`MAX_PROMPT`).
  - `an ID the scan does not find is unrestorable with reason 'session not found'` (no other fields).
  - `a session whose folder is missing is unrestorable with reason 'folder not found'`, still carrying `cwd` and labels.
  - `rows are ordered restorable first, then by lastActive newest first`.

- [ ] **Step 2: Run to verify they fail** — `npx vitest run packages/service/src/history.test.ts` — FAIL.
- [ ] **Step 3: Implement `restoreRows`**, one `scan()` per call, reasons spelled exactly as `find` spells them.
- [ ] **Step 4: Run to verify they pass** — PASS.
- [ ] **Step 5: Commit** — `feat(service): history rows for the restore list`

---

### Task 3: Wire the list into the service (hooks, Quit, routes, startup)

**Files:**
- Modify: `packages/service/src/http.ts` (`ServerDeps`, `applyHook`, quit route ~line 321, new routes next to the resume routes ~line 388)
- Modify: `packages/service/src/cli.ts` (create the list, subscribe it to the store, pass to server and to the spool drain at ~line 73)
- Test: `packages/service/src/http.test.ts`

**Interfaces:**
- Consumes: `RestoreList` (Task 1), `History.restoreRows`, `RestoreView` (Task 2).
- Produces (routes the web uses):
  - `GET /api/restore` → `RestoreView` (refused for non-local hosts like the other GETs).
  - `POST /api/restore/forget` body `{ sessionIds: string[] }` → `{ ok: true }`; non-string items ignored; a missing/invalid body → `{ ok: false, reason: 'bad request' }`. 403 without `controlAllowed`.
- New `ServerDeps` field:
  ```ts
  /** Sessions to offer after a restart; without it the restore routes do not exist. */
  restore?: { list: Pick<RestoreList, 'ended' | 'remove' | 'entries'>; view(ids: string[]): RestoreView };
  ```
  `applyHook`'s `deps` Pick gains `'restore'`.

- [ ] **Step 1: Write the failing tests** in a new `describe('restore routes')`, with a fake `restore` dep recording calls:
  - `GET /api/restore returns the view of the list's IDs`.
  - `POST /api/restore/forget is refused without control headers` (403) and `removes the posted IDs` (`remove` called with `['a','b']`, non-strings dropped).
  - `applyHook: SessionEnd calls ended(session_id, reason)` — including for a `session_id` the store does not know (Review Focus 2).
  - `applyHook: other events do not call ended`.
  - `quit route removes the session's ID when the quit succeeds`, and does not when it fails. The ID is read with `deps.store.entry(key)?.sessionId` **before** calling `quitter.quit` (the store forgets the session during the quit).

- [ ] **Step 2: Run to verify they fail** — `npx vitest run packages/service/src/http.test.ts` — FAIL.

- [ ] **Step 3: Implement**
  - `applyHook`: after `deps.store.hook(...)`, `if (p.hook_event_name === 'SessionEnd') deps.restore?.list.ended(p.session_id, p.reason)`.
  - Quit route: capture the ID first; on `r.ok` call `deps.restore?.list.remove([id])`.
  - Routes as specified above.
  - `cli.ts`: `const restoreList = new RestoreList(join(config.stateDir, 'restore.json'), Date.now)`; `store.onChange(() => restoreList.observe(store.sessionIds()))` registered **before** the first `store.refresh()`; `restore: { list: restoreList, view: ids => history.restoreRows(ids, running()) }` where `ids = restoreList.entries().map(e => e.sessionId)` is taken in the route handler; pass `restore` to the spool-drain `applyHook` call too.

- [ ] **Step 4: Run all service tests** — `npx vitest run packages/service` — PASS.
- [ ] **Step 5: Commit** — `feat(service): restore list routes, hook and quit wiring`

---

### Task 4: The "Restore last sessions?" dialog

**Files:**
- Modify: `packages/web/src/api.ts` (two functions next to `fetchResumeList`)
- Create: `packages/web/src/RestoreSessions.tsx`
- Test: `packages/web/src/RestoreSessions.test.tsx` (mock `./api` like `ResumeSession.test.tsx`)
- Modify: `packages/web/src/ResumeSession.tsx` → export `short` and `label` (label must accept `{ name?, title? }`) for reuse.

**Interfaces:**
- Consumes: `RestoreView`, `RestoreRow` from `@0v5rvi5w/service/history`; existing `resumeSession({ sessionId, model })`.
- Produces:
  ```ts
  // api.ts
  export async function fetchRestoreList(): Promise<RestoreView | undefined>;          // GET /api/restore
  export const forgetRestore = (sessionIds: string[]): Promise<JumpResult>;            // launchPost('/api/restore/forget', { sessionIds })
  // RestoreSessions.tsx
  export function RestoreSessions(props: { view: RestoreView; onClose: () => void }): JSX.Element;
  ```
  The board fetches; the dialog gets the view already loaded (so the board can decide whether to open it).

- [ ] **Step 1: Write the failing tests**
  - `lists rows with label, ~ folder and relative time`; restorable rows ticked; unrestorable rows unticked, disabled, showing their reason.
  - `button reads "Restore N" with N ticked`, and updates on untick; disabled at 0.
  - `Restore resumes ticked rows one at a time, newest first`: second `resumeSession` call not made until the first promise resolves; each called with `{ sessionId, model: '' }`.
  - `each row shows starting…, then restored or the failure reason`.
  - `Restore forgets unticked and unrestorable IDs, not failed ones`: `forgetRestore` called once with exactly those IDs.
  - `all succeeded → onClose called`; `any failed → stays open with a Close button`.
  - `Not now forgets every listed ID and closes`; Esc does the same.
  - `a double click on Restore starts one pass only` (Review Focus 5).

- [ ] **Step 2: Run to verify they fail** — `npx vitest run packages/web/src/RestoreSessions.test.tsx` — FAIL.
- [ ] **Step 3: Implement** the API functions and the dialog, with the same modal markup and classes as `ResumeSession` (title "Restore last sessions?", line "These sessions were open when they last ran.", buttons "Not now" / "Restore N" / "Close"). Buttons disabled while restoring.
- [ ] **Step 4: Run web tests** — `npx vitest run packages/web` — PASS.
- [ ] **Step 5: Commit** — `feat(web): Restore last sessions dialog`

---

### Task 5: The board opens it when empty; docs

**Files:**
- Modify: `packages/web/src/Board.tsx`
- Test: `packages/web/src/Board.test.tsx`
- Modify: `README.md` (a short "Restore after a restart" paragraph after the "Resume…" paragraph in "Using it"; `restore.json` in "Where state lives"), `CHANGELOG.md` (Unreleased → Added)

**Interfaces:**
- Consumes: `fetchRestoreList` (Task 4), `RestoreSessions` (Task 4).

- [ ] **Step 1: Write the failing tests** (mock `subscribe` to push views; mock `fetchRestoreList`)
  - `no fetch before the first sessions event` (Review Focus 4).
  - `first event with no sessions and a restorable row → dialog opens`.
  - `first event with sessions → no fetch, no dialog`.
  - `all rows unrestorable → no dialog`; `empty list → no dialog`.
  - `sessions → none (board becomes empty) → fetch again and open`.
  - `staying empty across events does not fetch again`; `the dialog closing does not reopen while still empty`.

- [ ] **Step 2: Run to verify they fail** — `npx vitest run packages/web/src/Board.test.tsx` — FAIL.
- [ ] **Step 3: Implement** in `Board`: track `loaded` (first event seen) and the previous count in a ref; fetch when (first event and count 0) or (count went from >0 to 0); open `RestoreSessions` with the view when it has a `restorable` row. Ignore a fetch result that arrives after sessions appeared.
- [ ] **Step 4: Write README and CHANGELOG entries**; run `npx vitest run` and `npm run build` (whole repo) — all PASS.
- [ ] **Step 5: Commit** — `feat(web): offer to restore sessions when the board is empty` and `docs: restoring sessions after a restart`

---

## Verify by hand (after Task 5, on the live port only if Ben agrees)

- Open three sessions, reboot, open the board → prompt lists them; Restore brings all three back.
- Close one session's window, `/exit` another; when the board is empty only the first is offered.
- Same two checks on macOS.
