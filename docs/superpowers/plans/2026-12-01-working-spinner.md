# Working Spinner Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show an animated working line at the bottom of the side panel transcript while the session works, starting the moment a prompt is sent.

**Architecture:** Pure helpers (`working.ts`) and a self-ticking `Working` component render the line. A `useWorking` hook in Panel combines the session view, the transcript items and two events from PromptBox (sent, interrupted) into "show this label since this time" or nothing. No service or core change.

**Tech Stack:** Preact 10, TypeScript, vitest + jsdom + @testing-library/preact.

**Spec:** `docs/superpowers/specs/2026-12-01-working-spinner-design.md`

## Global Constraints

- Web package only (`packages/web`); no change to `packages/core` or `packages/service`.
- Glyph cycle `· ✢ ✳ ✶ ✻ ✽` and back; static `✻` under `prefers-reduced-motion: reduce`.
- Pending-phase backstop: 15 000 ms with no new transcript entry and no state change. No timeout while `working`.
- Pending label `Working…` (with the ellipsis character); working label is `view.line`, falling back to `Working…` if empty.
- Run tests from the worktree root: `npx vitest run packages/web` (vitest also scans `.worktrees` from the main checkout, so never run from there).
- Commits: `git commit -s`, author Ben Hirschberg; no Co-Authored-By or AI attribution lines.

## Review Focus

1. Prompt sent while the session is already `working` (Claude Code queues it), then the turn ends: the spinner must hide, not linger as "pending" — pinned by a Task 3 test.
2. Scrolled up to read when the spinner appears or its text ticks: scroll position must not move (jsdom has no layout; check in the browser).
3. `/compact` running longer than 15 s with no state change: backstop hides the spinner mid-compaction (accepted spec risk; confirm whether the registry moves the session to `working`).
4. Browser tab in the background: timers throttle, so elapsed time must come from the clock, not from counting ticks — pinned by a Task 1 test.
5. Interrupt request that fails: the spinner must stay (only a successful interrupt hides it) — pinned by a Task 3 test.

---

### Task 1: Spinner helpers and the `Working` component

**Files:**
- Create: `packages/web/src/working.ts`, `packages/web/src/Working.tsx`
- Modify: `packages/web/src/theme.css` (style `.item.working`, `.working .glyph`)
- Test: `packages/web/src/working.test.ts`, `packages/web/src/Working.test.tsx`

**Interfaces:**
- Produces: `elapsed(ms: number): string`; `glyphAt(step: number): string`; `Working({ label, startedAt }: { label: string; startedAt: number })` rendering `<div class="item working" role="status"><span class="glyph" aria-hidden="true">…</span> {label} · {elapsed}</div>`.

- [ ] **Step 1: Write the failing tests**

`working.test.ts`:
```ts
expect(elapsed(0)).toBe('0s'); expect(elapsed(12_400)).toBe('12s'); expect(elapsed(-5)).toBe('0s');
expect(elapsed(65_000)).toBe('1m 05s'); expect(elapsed(3_725_000)).toBe('1h 02m');
expect([0,1,2,3,4,5,6,7,8,9,10].map(glyphAt).join('')).toBe('·✢✳✶✻✽✻✶✳✢·');
```
`Working.test.tsx` (fake timers, `vi.setSystemTime`):
- `shows the label and elapsed time`: startedAt = now − 12 000 → status text contains `Running npm test` and `12s`.
- `elapsed time follows the clock, not the tick count`: advance system time by 60 000 with a single timer tick → text contains `1m 12s`.
- `glyph changes over time`: record `.glyph` text, advance 150 ms → differs.
- `reduced motion shows a static glyph`: stub `window.matchMedia` to match `(prefers-reduced-motion: reduce)` → glyph is `✻` and unchanged after 1 000 ms; elapsed still updates.

- [ ] **Step 2: Run to verify they fail** — `npx vitest run packages/web/src/working packages/web/src/Working` → FAIL (modules missing).

- [ ] **Step 3: Implement.** `glyphAt` ping-pongs over the 6 glyphs (period 10). `Working` keeps one `step` state advanced by a ~130 ms interval (skipped under reduced motion) and a 1 s interval for the clock; elapsed is `Date.now() - startedAt` at render. Guard `window.matchMedia` being absent. CSS: dim text like the waiting line, glyph in the accent color, fixed width so text does not shift.

- [ ] **Step 4: Run to verify they pass** — same command → PASS.

- [ ] **Step 5: Commit** — `feat(web): working spinner line component (#12)`.

### Task 2: PromptBox reports sent and interrupted

**Files:**
- Modify: `packages/web/src/PromptBox.tsx`
- Test: `packages/web/src/PromptBox.test.tsx`

**Interfaces:**
- Produces: `PromptBox({ view, onSent, onInterrupt }: { view: SessionView; onSent?: () => void; onInterrupt?: () => void })`. `onSent` is called once after `sendPrompt` returns `ok: true`; `onInterrupt` once after `interrupt` returns `ok: true`. Neither is called on failure.

- [ ] **Step 1: Write the failing tests** in the existing `PromptBox` describe:
- `calls onSent after a successful send`; `does not call onSent when sending fails` (reason `VS Code did not respond`).
- `calls onInterrupt after a successful interrupt`; `does not call onInterrupt when interrupt fails` (reason `no pane`).

- [ ] **Step 2: Run to verify they fail** — `npx vitest run packages/web/src/PromptBox` → the two "calls" tests FAIL.

- [ ] **Step 3: Implement** the two optional props in `submit` and `stop`.

- [ ] **Step 4: Run to verify they pass** — same command → PASS.

- [ ] **Step 5: Commit** — `feat(web): prompt box reports sends and interrupts (#12)`.

### Task 3: `useWorking` and the panel wiring

**Files:**
- Create: `packages/web/src/useWorking.ts`
- Modify: `packages/web/src/Panel.tsx` (call the hook, pass callbacks to PromptBox, render `<Working>` as the last child of `.panel-body`, add the shown label to the stick-to-bottom layout effect's deps), `README.md` (one sentence in the panel section near line 64)
- Test: `packages/web/src/Panel.test.tsx` (new `describe('working spinner')`, sessions with `control: 'tmux'` so PromptBox renders)

**Interfaces:**
- Consumes: Task 1 `Working`; Task 2 `onSent` / `onInterrupt`.
- Produces: `useWorking(view: SessionView, items: PanelItem[]): { shown?: { label: string; startedAt: number }; onSent: () => void; onInterrupt: () => void }`.

Rules (from the spec; the state-change rule is this plan's reading of spec items 1 and 5):
- `onSent` records `pending = { at: Date.now(), ids: Set of current item ids, state: view.state, stateSince: view.stateSince }` and clears `stopped`.
- Pending ends when `view.state` or `view.stateSince` differs from the recorded ones (any state change — covers idle→working, working→blocked, and a prompt queued during a turn whose turn then ends); when an item of `kind: 'output'` appears whose id is not in `ids`; or 15 000 ms after the send or after the last change of `view.rev`, `view.state` or `items.length`, whichever is latest.
- `onInterrupt` clears pending and sets `stopped`; `stopped` clears when `view.state !== 'working'`.
- `shown`: undefined if `stopped`; else `{ label: view.line || 'Working…', startedAt: view.since }` while `working`; else `{ label: 'Working…', startedAt: pending.at }` while pending; else undefined.

- [ ] **Step 1: Write the failing tests** (`screen.queryByRole('status')`):
- `shows the activity and elapsed time while working`: `state: 'working', line: 'Running npm test', since: now − 12 000` → contains both.
- `no spinner when idle`; `no spinner when blocked on a question` (asks non-empty).
- `shows Working… right after a successful send on an idle session`.
- `no spinner after a failed send`.
- `a new command output entry ends the pending spinner`: send, then rerender with `rev: 2` and `fetchTranscript` resolving an extra `{ kind: 'output', id: 'o2', … }` → gone.
- `an output entry already present at send does not end it`.
- `pending hands over to working and hides when the turn ends`: send → rerender `working` (shows `view.line`) → rerender `idle` → gone.
- `review focus 1: a prompt sent during a turn does not linger after the turn ends`: start `working`, send, rerender `idle` → gone.
- `hides right after a successful interrupt while still working`, then rerender `idle`, then `working` again → shown.
- `review focus 5: stays when the interrupt fails`.
- `backstop`: fake timers; send → at 14 999 ms shown, at 15 000 ms gone. Second case: rerender with `rev: 2` at 10 000 ms → shown at 24 999, gone at 25 000.

- [ ] **Step 2: Run to verify they fail** — `npx vitest run packages/web/src/Panel` → new tests FAIL (no status role).

- [ ] **Step 3: Implement** `useWorking` per the rules and wire it in Panel; add the README sentence.

- [ ] **Step 4: Run to verify they pass** — `npx vitest run packages/web` → PASS, whole web suite green; then `npm run build` from the worktree root → succeeds.

- [ ] **Step 5: Commit** — `feat(web): working spinner at the bottom of the side panel (#12)`.
