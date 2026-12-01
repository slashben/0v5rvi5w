# Wide Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Widen the side panel to `max(460px, 65vw)` while you work in it, collapse it when you go back to the board, and keep board boxes readable when space is tight.

**Architecture:** `Board` owns a `wide` flag. `Panel` reports engagement (pointer down, focus in, typing) through a new `onActivate` prop. A pointer down on `.board`, opening/closing a session, or a document-level Escape clears the flag. A `panel-wide` class on `.app` drives the CSS width with a short transition. `Panel` keeps its transcript in place across width changes with a `ResizeObserver` (re-pin to bottom when stuck, otherwise restore the top visible item). Compact boxes come from a CSS container query on each `.column`.

**Tech Stack:** TypeScript, Preact, vitest + @testing-library/preact (jsdom), plain CSS in `packages/web/src/theme.css`.

**Spec:** `docs/superpowers/specs/2026-12-01-wide-panel-design.md`

## Global Constraints

- Work on branch `feat/wide-panel` (already created; the design doc is committed there). Never touch or push branch `history-full`.
- Commits use `git commit -s` (Signed-off-by, as in the repo history) and carry no `Co-Authored-By` line and no AI attribution.
- Expanded width: `max(460px, 65vw)`. Normal width: `460px`. Transition about 150–200ms (use `.18s`), none under `prefers-reduced-motion: reduce`.
- Under 900px nothing changes: the panel stays full screen (`@media (max-width: 900px)` rule must still win).
- No expanding on hover. No pin toggle.
- Collapse only on: pointer down in `.board` (boxes included), Escape, opening another session, closing the panel. Clicks in the header, tabs or the New Session dialog do not collapse.
- A panel always opens narrow.
- Tests: `npx vitest run packages/web/src/<file>`; full suite `npx vitest run`; build `npm run build`.

## Review Focus

1. Width below 900px with `panel-wide` set: the full-screen rule still applies (`.panel-wide .panel` has higher specificity than the media rule's `.panel`, so the wide rule must sit inside `@media (min-width: 901px)`). Visual check in Task 3.
2. Escape while the prompt box has text, or while the slash menu is open (PromptBox calls `preventDefault`): panel stays wide. Test in Task 1.
3. Escape inside the New Session dialog: closes the dialog only, panel stays wide (NewSession stops propagation). Test in Task 1.
4. Clicking × in a wide panel, then opening another box: the new panel opens narrow. Test in Task 1.
5. Transcript scrolled up to an older message when the panel widens: that message stays at the top instead of the view jumping. Test in Task 2.

---

### Task 1: Expand/collapse state and width

**Files:**
- Modify: `packages/web/src/Board.tsx`
- Modify: `packages/web/src/Panel.tsx:58-59` (props), `:134` (the `<aside>`)
- Modify: `packages/web/src/theme.css:62` and the `@media (max-width: 900px)` block
- Test: `packages/web/src/Board.test.tsx`

**Interfaces:**
- Produces: `Panel` prop `onActivate?: () => void`, called on `pointerdown`, `focusin`, and any `keydown` other than Escape inside the `<aside>`. Class `panel-wide` on `.app` while wide.

- [ ] **Step 1: Write the failing tests** in a new `describe('wide panel')` in `Board.test.tsx`. Helpers: `const app = (c: HTMLElement) => c.querySelector('.app')!; const isWide = (c: HTMLElement) => app(c).classList.contains('panel-wide');` Open a panel with `fireEvent.click(screen.getByText('alpha'))` first.
  - `'opens narrow'`: after opening, `isWide` is false.
  - `'a pointer press in the panel widens it'`: `fireEvent.pointerDown(container.querySelector('.panel-body')!)` → `isWide` true.
  - `'focus in the prompt box widens it'`: `fireEvent.focusIn(container.querySelector('textarea')!)` → true.
  - `'a pointer press on the board collapses it'`: widen, then `fireEvent.pointerDown(container.querySelector('.board')!)` → false.
  - `'clicking another box switches and collapses'`: widen, `fireEvent.pointerDown(screen.getByText('beta'))` + `fireEvent.click(screen.getByText('beta'))` → false, and the panel title is `beta`.
  - `'clicking the header does not collapse'`: widen, `fireEvent.pointerDown(screen.getByRole('tab', { name: 'Sessions' }))` → still true.
  - `'Escape collapses when the prompt box is empty'`: widen, `fireEvent.keyDown(textarea, { key: 'Escape' })` → false. Also from `document.body` → false.
  - `'Escape with text in the prompt box does not collapse'`: widen, `fireEvent.input(textarea, { target: { value: 'hi' } })`, keyDown Escape on textarea → true.
  - `'Escape already handled (defaultPrevented) does not collapse'`: widen, dispatch `new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })` on body after calling `preventDefault()` in a capture listener → true.
  - `'Escape in the New Session dialog closes only the dialog'`: widen, click "New session", keyDown Escape on the dialog → dialog gone, still wide.
  - `'closing a wide panel and opening another opens it narrow'`: widen, click `Close panel`, click `beta` → false.
  - `'typing in the panel after Escape widens it again'`: widen, Escape (empty) → false, `fireEvent.keyDown(textarea, { key: 'a' })` → true.

- [ ] **Step 2: Run** `npx vitest run packages/web/src/Board.test.tsx` — the new tests fail (no `panel-wide` class).

- [ ] **Step 3: Implement.**
  - `Board`: `const [wide, setWide] = useState(false)`. A `select(key: string | undefined)` that sets `openKey` and `setWide(false)`; use it for `Box onOpen`, `Panel onClose`, and Workspaces `onOpenSession`. `onPointerDown={() => setWide(false)}` on `.board`. Pass `onActivate={() => setWide(true)}` to `Panel`. Add `panel-wide` to `.app` when `openView && wide`.
  - Escape: a `useEffect` adding a `keydown` listener on `document` (bubble phase): if `e.key === 'Escape' && !e.defaultPrevented` and the target is not an `HTMLInputElement`/`HTMLTextAreaElement` with a non-empty `value`, `setWide(false)`. Remove it on unmount.
  - `Panel`: on the `<aside>`, `onPointerDown={onActivate} onFocusIn={onActivate} onKeyDown={e => { if (e.key !== 'Escape') onActivate?.(); }}`.
  - CSS: add `transition: width .18s ease` to `.panel`; add `@media (min-width: 901px) { .panel-wide .panel { width: max(460px, 65vw); } }`; add `@media (prefers-reduced-motion: reduce) { .panel { transition: none; } }`.

- [ ] **Step 4: Run** `npx vitest run packages/web/src/Board.test.tsx packages/web/src/Panel.test.tsx` — all pass.

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/Board.tsx packages/web/src/Panel.tsx packages/web/src/theme.css packages/web/src/Board.test.tsx
git commit -s -m "feat(web): widen the panel while it has focus (#7)"
```

### Task 2: Keep the transcript in place when the width changes

**Files:**
- Create: `packages/web/src/scrollAnchor.ts`
- Test: `packages/web/src/scrollAnchor.test.ts`
- Modify: `packages/web/src/Panel.tsx` (scroll handling near `:122-130`)
- Modify: `packages/web/src/theme.css:77` (`.panel-body`)
- Test: `packages/web/src/Panel.test.tsx`

**Interfaces:**
- Produces:
  - `type Anchor = { el: Element; offset: number }`
  - `captureAnchor(scroller: HTMLElement): Anchor | undefined`: the first child of `scroller` whose `getBoundingClientRect().bottom` is greater than the scroller's rect `top`; `offset` = child rect `top` − scroller rect `top`. `undefined` when there are no children.
  - `restoreAnchor(scroller: HTMLElement, a: Anchor): void`: if `a.el` is still inside `scroller`, add (child rect `top` − scroller rect `top` − `a.offset`) to `scroller.scrollTop`.

- [ ] **Step 1: Write the failing tests** in `scrollAnchor.test.ts` (jsdom). Stub `getBoundingClientRect` per element with `vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({ top, bottom } as DOMRect)`.
  - `'captures the first child that reaches below the top edge'`: scroller top 100; children with (top, bottom) (40, 90), (90, 150), (150, 200) → `el` is the second child, `offset` −10.
  - `'returns undefined for an empty scroller'`.
  - `'restore moves scrollTop by how far the anchor drifted'`: anchor offset −10, scrollTop 500, child now at top 60 with scroller top 100 → scrollTop becomes 470.
  - `'restore ignores an anchor that is no longer in the scroller'`: removed element → scrollTop unchanged.

- [ ] **Step 2: Run** `npx vitest run packages/web/src/scrollAnchor.test.ts` — fails (module missing).

- [ ] **Step 3: Implement `scrollAnchor.ts`** as specified in Interfaces.

- [ ] **Step 4: Run** the same command — passes.

- [ ] **Step 5: Write the failing Panel tests** in a new `describe('width changes')` in `Panel.test.tsx`. Install a fake `ResizeObserver` on `globalThis` that records its callback (restore it in `afterEach`); trigger by calling the recorded callback. Set `scrollHeight`/`clientHeight` with `Object.defineProperty` on `.panel-body`.
  - `'stuck to the bottom: a resize re-pins to the bottom'`: render with items, set scrollHeight 1000, clientHeight 200, scrollTop 800, fire `scroll`; change scrollHeight to 700; trigger RO → scrollTop 700 (pinned to scrollHeight, as the existing layout effect does).
  - `'scrolled up: a resize keeps the top visible item in place'` (Review Focus 5): scrollTop 100, fire `scroll` with item rects stubbed so item 2 is the anchor at offset 0; move item 2's rect up by 40; trigger RO → scrollTop decreased by 40.
  - `'without ResizeObserver the panel still renders'`: delete the global, render → no throw.

- [ ] **Step 6: Run** `npx vitest run packages/web/src/Panel.test.tsx` — the new tests fail.

- [ ] **Step 7: Implement in `Panel`.** Keep an `anchor = useRef<Anchor>()`; in `onScroll`, after updating `stick`, set `anchor.current = stick.current ? undefined : captureAnchor(el)`. A `useEffect` (on mount, guarded by `typeof ResizeObserver !== 'undefined'`) observes the scroller: on callback, if `stick.current` set `scrollTop = scrollHeight`, else if `anchor.current` call `restoreAnchor`. Disconnect on unmount. Add `overflow-anchor: none` to `.panel-body` so the browser's own scroll anchoring does not adjust a second time.

- [ ] **Step 8: Run** `npx vitest run packages/web/src` — all pass.

- [ ] **Step 9: Commit**

```bash
git add packages/web/src/scrollAnchor.ts packages/web/src/scrollAnchor.test.ts packages/web/src/Panel.tsx packages/web/src/Panel.test.tsx packages/web/src/theme.css
git commit -s -m "feat(web): keep the transcript in place when the panel width changes (#7)"
```

### Task 3: Compact boxes, visual check, README

**Files:**
- Modify: `packages/web/src/theme.css` (`.column`, new `@container` block)
- Modify: `README.md` ("Using it" section, after the paragraph about when a session counts as seen)
- Modify: `docs/superpowers/specs/2026-12-01-wide-panel-design.md` (record the final threshold)

**Interfaces:**
- Consumes: `panel-wide` class from Task 1.

- [ ] **Step 1: Add the container query.** `.column { container-type: inline-size; }` and `@container (max-width: 210px) { .box .folder, .box .line .model { display: none; } }`. Querying each column rather than `.board` means the single-column layout under 900px, where each column is full width, never goes compact. 210px is about the per-column width of the spec's 700px board threshold. Record this refinement in the spec's "Compact boxes" paragraph.

- [ ] **Step 2: Build and run the app** (`npm run build`, then use the `run` skill or open http://127.0.0.1:4777 with the service running). With at least three sessions on the board, take screenshots at viewport widths 1440, 1920 and 800, each with the panel normal and wide (click in the transcript to widen, click the board to collapse). Check:
  - the wide panel is about 65% of the viewport and the board stays visible, not covered;
  - at 1440 wide, boxes are compact (name and status line only) and names are readable; at 1920 wide, adjust the threshold if columns are clearly wide enough for full boxes or too narrow for compact ones;
  - at 800 the panel is full screen whatever the state (Review Focus 1);
  - the width animates, and the transcript keeps its place both when stuck to the bottom and when scrolled up.
  Tune `210px` if the screenshots call for it and update the spec to match.

- [ ] **Step 3: README.** Add one paragraph to "Using it": the panel widens to about two thirds of the screen when you click or type in it, and returns to normal when you click the board or a box, or press Escape (with no text in a field); on narrow boards, boxes hide the folder and model.

- [ ] **Step 4: Run** `npx vitest run` and `npm run build` — both pass.

- [ ] **Step 5: Commit**

```bash
git add packages/web/src/theme.css README.md docs/superpowers/specs/2026-12-01-wide-panel-design.md
git commit -s -m "feat(web): compact boxes on narrow columns; document the wide panel (#7)"
```
