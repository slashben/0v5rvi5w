# Restore the last sessions after a restart

## Intent

A shutdown or reboot kills every running Claude Code session. Bringing them back today means opening "Resume…"
once per session and remembering which ones were open. The dashboard should remember the open sessions itself
and, when the board comes up empty, offer to bring them all back in one click.

The trigger is deliberately platform-neutral: no boot IDs, no systemd or launchd hooks. It must work the same on
Linux and macOS.

## Goals

- The service keeps a list of "sessions to restore": every session that has been open and was not ended on purpose.
- When the board has no sessions and the list has at least one restorable entry, the page asks whether to restore them.
- Sessions not seen running for 7 days drop off the list, so it does not fill with old sessions.
- One click restores all of them (each through the existing Resume path), with per-session progress and failures.
- Ending a session on purpose (Quit in the panel, `/exit`, Ctrl+D) removes it from the list immediately.

## Non-goals

- Distinguishing a reboot from a closed terminal window. Both leave the session on the list; Ben wants a session
  whose window he closed to come back on restore.
- Restoring window positions, terminal tabs, or the original terminal kind (a VS Code or plain-terminal session
  comes back in a new GNOME Terminal / Terminal.app window with tmux, like any resume).
- Restoring Claude Desktop sessions in the Desktop app (they are offered only if Resume can find them; see below).
- Several named saved sets, or a manual "Save" button.
- Restoring without the browser (at login, from the CLI).

## Anti-goals

- Anything Linux-only or macOS-only in how the list is kept or when the prompt shows.
- A prompt that keeps coming back after Ben answered it.
- The browser naming folders, config folders or argv: restore sends only session IDs to the existing Resume route,
  which takes everything else from its own scan.
- Silent failure: every session that does not come back says why.

## What was checked

- Resume exists (`packages/service/src/history.ts`, `Launcher.resume` in `launch.ts`, `POST /api/resume` with
  `{ sessionId, model }`). It looks the session up in a scan of the config folders' transcripts, refuses running
  sessions and missing folders, opens a terminal with tmux, waits up to 10 s for a new `0v5-*` tmux session, and
  allows one resume at a time. `model: ''` means "the session's own model".
- `GET /api/resume/sessions` returns closed sessions grouped by workspace with name/title/last prompt
  (`ResumeList`), already excluding running ones.
- The store drops a session on a `SessionEnd` hook matched by session ID (`store.ts`), and otherwise when the
  registry scan finds its process dead.
- Panel Quit types `/quit` into the session (`quit.ts`), so it ends with a normal `SessionEnd` hook.
- `SessionEnd` carries a `reason`. In this machine's event log every one seen is `prompt_input_exit` (7 of 7).
  A killed process (window closed, reboot) sends no `SessionEnd` at all, since the process dies before it can.
- The service keeps small state files in `stateDir` (`~/.local/state/0v5rvi5w` on Linux): `seen.json`, `colors.json`.

## Approaches

### When to save

1. **Snapshot of open sessions every minute.** Simple, but after a reboot the service starts with an empty board
   and the next snapshot overwrites the list with nothing before Ben opens the browser. Rejected.
2. **Add on open, remove only on a deliberate end (chosen).** The list survives the board going empty; it changes
   only when a session appears or ends on purpose, and is written to disk at that moment.

### When to ask

1. **Boot ID / OS shutdown hooks.** Precise, but Linux-specific. Rejected by Ben.
2. **Board empty and the list non-empty (chosen, Ben's).** Same on every platform.

### Who drives the restore

1. **The page drives it (chosen).** The dialog calls the existing `POST /api/resume` once per ticked session, in
   order, and marks each row. The service only gains the list and its routes. Closing the tab mid-restore stops
   the rest; they stay on the list and the prompt returns.
2. **The service drives it** with a queue and a status route. Survives a closed tab, about twice the new code. Rejected.
3. **All sessions as tabs of one terminal window.** Different terminal plumbing per platform, and Jump assumes a
   window per session. Rejected.

## Design

### The list (`packages/service/src/restorelist.ts`, new)

A small persisted set, file `<stateDir>/restore.json`: `{ "sessions": [{ "sessionId": string, "lastSeenAt": number }] }`.
Written atomically (write a temp file, rename) on every change. A missing or unreadable file is an empty list.

- **Add / refresh:** when a session with a session ID appears in the store (hook or registry), add it if absent.
  While it is in the store, refresh its `lastSeenAt` (at most once a minute per session, to bound writes; my call).
- **Expire:** entries whose `lastSeenAt` is more than 7 days old are dropped (on load and when the list is read).
  Ben chose to drop old sessions; 7 days is my call.
- **Remove:** on a `SessionEnd` hook matched by session ID whose `reason` is anything other than `other`
  (`prompt_input_exit`, `logout`, `clear`, `resume`, …). `/clear` and in-session `/resume` end the old ID and
  start a new one, which is added on its own; the old ID must not come back. A `SessionEnd` with reason `other`
  or no reason keeps the entry (my call: that reason is what Claude Code uses for endings it does not classify,
  which is closest to "killed").
- **Remove:** on panel Quit, as soon as the quit succeeds, regardless of the hook (belt and braces: the hook can
  be lost if the service is busy or restarting).
- **No hook at all** (process gone, found dead by the registry scan): keep.
- **Remove:** when the user answers the prompt (below).

### Routes

- `GET /api/restore` → `{ sessions: ResumeRow & { cwd } [] }`: the list's IDs that are **not running**, joined with
  the Resume scan (name, title, last prompt, config folder, folder, last activity). IDs the scan cannot find, and
  sessions whose folder is missing, are returned with `restorable: false` and a reason ("session not found",
  "folder not found"), so the dialog can show them unticked and disabled. Refused for non-local hosts as today.
- `POST /api/restore/forget` with `{ sessionIds: string[] }` → `{ ok: true }`: removes those IDs from the list.
  Behind `controlAllowed`.

Restoring itself uses the existing `POST /api/resume` with `{ sessionId, model: '' }`.

### When the page asks

The board fetches `GET /api/restore` when it loads and whenever its session list becomes empty. If the board
has no sessions and the response has at least one **restorable** entry, the restore dialog opens by itself.
Entries that are all unrestorable do not open it (they stay on the list until they expire; my call).

The re-check when the board becomes empty during use is intended (Ben's call): closing the window of the last
open session mid-day brings up the dialog offering that session back.

- Every answer clears the asked-about entries, so the prompt does not return on reload or in another tab:
  - **Restore:** each session restored successfully stays on the list (it is open again, so `GET /api/restore`
    no longer returns it). Unticked and unrestorable sessions are forgotten via `/api/restore/forget`.
  - **Not now** (and Esc): all listed sessions are forgotten, restorable or not.
  - **A click outside** only closes the dialog and forgets nothing (the dialog opens unasked; a stray click must not
    lose the list). It is offered again the next time the board becomes empty or the page loads.
- Sessions that **failed** to restore stay on the list (my call), so the next empty board offers them again.

A "Restore…" entry point outside the empty board is out of scope; if a session was already started before the
board was opened, there is no prompt. (Possible later: a header button whenever the list is non-empty.)

### The dialog (`packages/web/src/RestoreSessions.tsx`, new)

```
┌ Restore last sessions? ─────────────────────────────┐
│ These sessions were open when they last ran.        │
│ ☑ issue-14-fix        ~/projects/0v5rvi5w   2h ago  │
│ ☑ SUB-10276 analysis  ~/work/hub            2h ago  │
│ ☑ email-digest        ~/projects/digest     3h ago  │
│ ☐ (folder not found)  ~/tmp/scratch                 │
│                           [Not now] [Restore 3]     │
└─────────────────────────────────────────────────────┘
```

- Same modal behaviour as "Resume…" (focus on open, Esc closes = Not now; a click outside closes without forgetting).
- Rows: name, else title, else "(untitled)"; the folder with `~`; relative last activity. Restorable rows ticked;
  unrestorable rows unticked, disabled, with their reason.
- **Restore N** resumes the ticked sessions one after another, newest activity first, each awaited before the next
  (Resume allows one at a time). Each row shows "starting…", then "restored" or the failure reason. Buttons are
  disabled while it runs. When all are done, the dialog closes if every one succeeded, otherwise it stays open
  showing the failures with a Close button.

## Tests

- List: add on appear (once); `lastSeenAt` refreshed while open, throttled; entries older than 7 days dropped; remove on `SessionEnd` with `prompt_input_exit`, `clear`, `logout`, `resume`; keep on
  `SessionEnd` with `other` or no reason; keep when the store drops a dead session; remove on a successful panel
  Quit; persisted and reloaded; missing/corrupt file → empty; atomic write.
- `GET /api/restore`: running sessions excluded; join with the scan; unknown ID and missing folder marked
  unrestorable with reasons.
- `POST /api/restore/forget`: refused without control headers; removes only the named IDs.
- Board: opens the dialog when empty and at least one entry is restorable; not when the board has sessions, the list is empty, or every entry is unrestorable; re-checks when the
  board becomes empty.
- Dialog: ticks and disabled rows; Restore calls resume in order and waits for each; per-row status; failure keeps
  the dialog open and the session on the list; Not now forgets all; unticked are forgotten on Restore.

## To verify by hand

- Linux: open three sessions, reboot, open the board: the prompt lists them; Restore brings all three back.
- Close one session's terminal window, `/exit` another: on the next empty board only the first is offered.
- Same two checks on macOS.

## Left to the builder

- How the list hooks into the store (a store listener on session add/remove vs. calls from `applyHook` and the quit route).
- Sharing the row-label and relative-time helpers with `ResumeSession.tsx`.
- Dialog styling within the theme.
