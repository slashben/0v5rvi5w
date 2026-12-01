# Session Model Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show each session's current model on its board box (family name) and in the side panel header (display name).

**Architecture:** The raw model ID lives on the tracked session state (`Tracked.model`). It is set by a `SessionStart` hook that carries `model`, and by a new `model` event the store emits after reading the transcript tail when a session is added and when a turn ends. The store exposes the raw ID on `SessionView`; the web package formats it.

**Tech Stack:** TypeScript, npm workspaces (`packages/core`, `packages/service`, `packages/web`), Preact, vitest.

**Spec:** `docs/superpowers/specs/2026-12-01-session-model-design.md`

## Global Constraints

- Work on branch `session-model` (create it from `main`). Never touch or push branch `history-full`.
- Commits carry no `Co-Authored-By` line and no AI attribution.
- Latest observation wins; an observation without a value never clears `Tracked.model`.
- `<synthetic>` and non-string `message.model` values are never stored or shown.
- When no source has a value, nothing is rendered (no placeholder, no guess).
- Transcript text and model IDs are untrusted: render them as text only.
- Tests: `npx vitest run <path>`; full suite `npx vitest run`; build `npm run build`.

## Review Focus

1. A transcript whose most recent assistant entry is `<synthetic>` (API error): the previous real model stays shown. Test in Task 1 (`lastModel`).
2. A `SessionStart` on resume without `model` after a model was known: the label does not disappear. Test in Task 1 (reducer).
3. A session with no hooks (`hooked: false`): the model still updates when the registry reports idle. Test in Task 2.
4. An ID that does not fit the pattern (for example `claude-3-5-sonnet-20241022` or a third-party ID): shown raw, clipped on the box, never mangled. Test in Task 3.
5. A blocked box with long wrapping text: the label stays dim and on the last row. Class-level test in Task 3; visual check in Task 4.

---

### Task 1: Core — model on transcript items and tracked state

**Files:**
- Modify: `packages/core/src/types.ts`, `packages/core/src/transcript.ts`, `packages/core/src/state.ts`
- Test: `packages/core/src/transcript.test.ts`, `packages/core/src/state.test.ts`

**Interfaces:**
- Produces:
  - `HookPayload.model?: string`
  - `Tracked.model?: string`
  - `Ev` gains `{ t: 'model'; at: number; model: string }`
  - `PanelItem.model?: string` (set only on `kind: 'assistant'` items)
  - `export function lastModel(items: PanelItem[]): string | undefined` in `transcript.ts`

- [ ] **Step 1: Write failing transcript tests** in `transcript.test.ts`:
  - an assistant line with `message.model: 'claude-opus-5-5'` and a text block gives an item with `model === 'claude-opus-5-5'`;
  - `message.model: '<synthetic>'` gives an item with `model === undefined`;
  - `lastModel` over items `[assistant claude-opus-5-5, user, assistant (no model)]` returns `'claude-opus-5-5'`; over `[]` returns `undefined`.
- [ ] **Step 2: Write failing reducer tests** in `state.test.ts`:
  - hook `SessionStart` with `model: 'claude-fable-5-2'` sets `model`, and does not change `state`;
  - hook `SessionStart` without `model` keeps an existing `model`;
  - `{ t: 'model', at, model: 'claude-opus-5-5' }` replaces an existing `model` and changes nothing else (same `state`, `stateSince`, `hooked`).
- [ ] **Step 3: Run** `npx vitest run packages/core` — the new tests fail.
- [ ] **Step 4: Implement.** In `parseLine`, read `message.model` once per assistant line; keep it only if it is a non-empty string other than `<synthetic>`; set it on the assistant items of that line. `lastModel` scans from the end for the first item with a `model`. In `reduceHook` add a `SessionStart` case (`typeof p.model === 'string' && p.model ? { ...s, model: p.model } : s`). In `reduce` add the `model` case (`{ ...s, model: e.model }`; it must not set `hooked`).
- [ ] **Step 5: Run** `npx vitest run packages/core` — all pass.
- [ ] **Step 6: Commit** `feat(core): track the session's model`.

### Task 2: Service — read the model and expose it on the view

**Files:**
- Modify: `packages/service/src/store.ts`
- Test: `packages/service/src/store.test.ts`

**Interfaces:**
- Consumes: `lastModel`, the `model` event, `Tracked.model` from Task 1.
- Produces: `SessionView.model?: string` (raw ID; the key is absent when unknown).

- [ ] **Step 1: Write failing tests** in `store.test.ts`, using the existing injected `tail` dep:
  - a session whose tail has an assistant item with `model: 'claude-opus-5-5'` has `views()[0].model === 'claude-opus-5-5'` after the first `refresh()` (also when its registry status is `busy`);
  - after a `Stop` hook, with the tail now returning `claude-sonnet-5-5`, the view shows `claude-sonnet-5-5`;
  - a `SessionStart` hook with `model` on a session whose tail is empty sets the view's model;
  - a session with no hooks: when the registry status changes to `idle` and the tail returns a new model, the view follows;
  - a session with an empty tail and no hook model has no `model` key in its view.
- [ ] **Step 2: Run** `npx vitest run packages/service/src/store.test.ts` — the new tests fail.
- [ ] **Step 3: Implement.** Add `private readModel(rec: Rec, at: number): void` that takes `lastModel(this.itemsOf(rec))` and, if defined and different from `rec.tracked.model`, reduces a `model` event. Call it: in `add` (for every status, after the registry event); in `hook` after reducing a `Stop` or `StopFailure` event; in `refresh` after a changed registry event whose new status is `idle`. In `view`, add `...(t.model ? { model: t.model } : {})`.
- [ ] **Step 4: Run** `npx vitest run packages/service` — all pass.
- [ ] **Step 5: Commit** `feat(service): expose the session's model on views`.

### Task 3: Web — names, box label, panel header

**Files:**
- Modify: `packages/web/src/format.ts`, `packages/web/src/Box.tsx`, `packages/web/src/Panel.tsx`, `packages/web/src/theme.css`
- Test: `packages/web/src/format.test.ts`, `packages/web/src/Board.test.tsx`, `packages/web/src/Panel.test.tsx`

**Interfaces:**
- Consumes: `SessionView.model` from Task 2.
- Produces: `modelName(id: string): string`, `modelFamily(id: string): string` in `format.ts`.

- [ ] **Step 1: Write failing format tests:**

  | id | `modelName` | `modelFamily` |
  |---|---|---|
  | `claude-opus-5-5` | `Opus 5.5` | `opus` |
  | `claude-fable-5-2` | `Fable 5.2` | `fable` |
  | `claude-fable-5` | `Fable 5` | `fable` |
  | `claude-opus-4-8` | `Opus 4.8` | `opus` |
  | `claude-haiku-5-5` | `Haiku 5.5` | `haiku` |
  | `claude-opus-4-8-20250101` | `Opus 4.8` | `opus` |
  | `claude-sonnet-5-5[1m]` | `Sonnet 5.5 [1m]` | `sonnet` |
  | `claude-3-5-sonnet-20241022` | unchanged | unchanged |
  | `some-other-model` | unchanged | unchanged |

- [ ] **Step 2: Write failing component tests:**
  - Board/Box: a view with `model: 'claude-opus-5-5'` renders an element with class `model` inside `.line`, text `opus`, `title` `Opus 5.5`; a view without `model` renders no `.model` element.
  - Panel: a view with `model: 'claude-opus-5-5'` renders `Opus 5.5` in `.panel-meta` with `title` `claude-opus-5-5`; without a model there is no `.model` element.
- [ ] **Step 3: Run** `npx vitest run packages/web` — the new tests fail.
- [ ] **Step 4: Implement.** Pattern: `/^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:-\d{6,})?(\[1m\])?$/`. In `Box.tsx` the label is a `<span class="model">` placed after the text inside `.line`. In `Panel.tsx` it sits beside the state span (group the two so the jump button stays on the right). CSS: `.line` becomes a flow root; `.line .model { float: right; margin-left: 8px; max-width: 50%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--dim); font-weight: 400; }`, and the same dim, normal-weight colour must win on `.box.state-blocked .line`; `.panel-meta .model { color: var(--dim); margin-left: 8px; }`.
- [ ] **Step 5: Run** `npx vitest run packages/web` — all pass.
- [ ] **Step 6: Commit** `feat(web): show the model on boxes and in the panel`.

### Task 4: Verify in the running dashboard

- [ ] **Step 1:** `npx vitest run` — whole suite passes. `npm run build` — succeeds.
- [ ] **Step 2:** `systemctl --user restart 0v5rvi5w.service`, then `curl -s localhost:4777/api/sessions` (or the route the board uses) and confirm live sessions carry `model` with the expected IDs.
- [ ] **Step 3:** Open the board in the browser and check: a short line (status left, model right on one row); a wrapping line (label on the last row); a blocked box if one exists (label dim, not bold); the panel header. Report anything that could not be checked.
- [ ] **Step 4:** Commit the spec and this plan with `docs: session model design and plan` if not yet committed.
