# Widen the side panel while it has focus (issue #7)

## Intent

When you work with one session (reading its transcript, diffs and code blocks, answering it),
the 460px panel is cramped and long lines wrap, while most of the screen goes to the board.
The panel should widen while you are working in it and return to normal when you go back to the board.

## Goals

- Panel expands to `max(460px, 65vw)` when you press the pointer anywhere in it or focus moves
  into it (prompt box, answer fields, buttons).
- Panel collapses to 460px on a click on the board area, including a box (a click, not a mouse press: collapsing on press moves the boxes before the button is released, and the click is lost). Clicking another
  box switches the panel to that session (existing behavior) and collapses it.
- Escape collapses the panel when the focused element is not a text field with text in it.
- The width change animates briefly (about 150–200ms).
- The transcript keeps its place across the width change: if it was stuck to the bottom it stays at
  the bottom; otherwise the message you were reading stays in view.
- The board stays visible next to the panel, never covered. When the board is narrow, boxes switch
  to a compact layout.

## Non-goals

- No pin toggle (the optional item in the issue). Can be added later.
- No change under 900px, where the panel is already full screen.
- No expanding on hover.

## Anti-goals

- The layout must not jump when you only move the mouse.
- Clicks outside both the panel and the board (header tabs, "New session", the New Session dialog)
  must not collapse the panel. Collapse happens only on board clicks and Escape, not whenever
  focus leaves the panel.

## Approaches

**Expand/collapse state**
- *Chosen:* a `wide` flag in `Board`. Pointer press or focus inside the panel sets it. A pointer press
  on `.board` clears it, and so does Escape. A `panel-wide` class on `.app` sets the panel width.
- *Rejected:* pure CSS `:focus-within`. Clicking plain transcript text focuses nothing, and clicking
  the header would collapse the panel.

**Compact boxes** (the user picked compact over squeezing three full columns or stacking into one)
- *Chosen (B):* a CSS container query on `.board`. Below a width threshold (about 700px, tune with
  screenshots), boxes hide the folder line and the model tag and keep the name and status line. This
  follows the actual space: a wide monitor keeps full boxes even with the panel expanded, and a
  narrow window gets compact boxes even with the panel at normal width.
  *As built:* the query is on each `.column` (`max-width: 210px`, about a third of a 700px board), so
  the single full-width column under 900px never goes compact. Checked with screenshots: at 1440 and
  1920 wide (panel expanded) columns are 147px and 203px and compact; with the panel normal they are
  305px and 465px and full.
- *Rejected (A):* compact only while `panel-wide` is set. Ties detail to panel state instead of
  available space.

## Constraints

- Existing code: the panel width is in `packages/web/src/theme.css` (`.panel { width: 460px }`). The
  panel is keyed by session in `Board.tsx`, and `Panel.tsx` re-pins the transcript to the bottom only
  when items change, so a resize needs its own re-pin or anchor (e.g. a `ResizeObserver` on the
  scroller).
- Escape must not conflict with the existing Escape handlers in `PromptBox` (dismissing the slash
  menu) and `NewSession` (closing the dialog, which already stops propagation).
- The panel opens narrow: nothing focuses it on open.

## Left to the builder

- The exact container-query threshold and which box details to hide, decided from screenshots at
  1440px and 1920px viewport widths.
- How the transcript anchor is kept while not stuck to the bottom.
- Whether a Workspaces "open session" action opens the panel narrow (default) or wide.
