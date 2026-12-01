# Working spinner in the side panel (issue #12)

## Why

After you send a prompt from the side panel, nothing shows that the agent picked it up until the first reply or
tool call lands. The panel looks like an idle session, so you cannot tell whether the prompt arrived. A spinner at
the bottom of the transcript, like Claude Code's own in the terminal, closes that gap.

## Goals

- While the session is `working`, show a spinner line below the last transcript entry: a rotating glyph, the
  current activity, and the turn's elapsed time.
- Show it the moment Send succeeds, before any hook arrives, so there is no gap.
- Hide it when the turn ends, when the session blocks (the ask card takes its place), or right after you press
  interrupt.

## Non-goals

- No spinner on board boxes (decided: skip; working boxes already show activity and time, and many animated glyphs
  would be noise). The component should be reusable if this changes later.
- No change to the service or core: the "just sent" state lives only in the browser tab that sent.

## Anti-goals

- A spinner that spins forever after something that never starts a turn (`/model`, `/color`, a prompt typed into an
  open terminal menu).
- Forcing a scroll when you have scrolled up to read.

## Approaches

- **A. Panel-local (chosen).** PromptBox reports sent / failed / interrupted to Panel; Panel keeps a "sent" mark and
  renders a spinner component that combines it with the session view and transcript items. No backend change; the
  early phase shows only in the sending tab.
- **B. Service-side pending state.** The service marks a session "prompt pending" after a send and pushes it to
  every viewer. Covers all tabs and boxes, but touches core state, the store and transcript watching, all for the
  second or so before the real hook arrives. Rejected as out of proportion.

## Behavior (decided)

The spinner shows when `view.state === 'working'`, or when a send is pending.

A pending send starts when `sendPrompt` returns ok. It ends at the first of:

1. The session's state becomes `working` (from then on the state drives the spinner) or `blocked`.
2. A transcript `output` item (a built-in command's `<local-command-stdout>`, which the transcript parser already
   turns into `kind: 'output'`) appears that was not in the transcript at send time: the command finished.
3. The send fails: never pending; the existing failure message shows.
4. You press interrupt: pending ends, and the spinner hides immediately even if the tracked state is still
   `working` (the state lags an Esc interrupt by seconds). It stays hidden until the state leaves `working` or a
   new prompt is sent.
5. Backstop: 15 seconds pass with no new transcript entry and no state change since the send (or since the last
   such change). Only the pending phase has a backstop; a `working` session spins with no timeout.

Status line: while `working`, the view's `line` (the tracked activity, which the service already falls back to
"Thinking…") and the elapsed time since `view.since` (the turn start). While only pending, "Working…" and the time
since the send.

Placement: the last child of the transcript scroller, below the existing blocked waiting line. It follows the
panel's existing stick-to-bottom rule: when you are at the bottom it stays in view; when scrolled up, appearing or
changing does not move you.

Reduced motion: under `prefers-reduced-motion: reduce` the glyph is static; the status line and elapsed time still
update.

## Builder's calls

- Glyph sequence `· ✢ ✳ ✶ ✻ ✽` (and back), stepped by a JS timer around 120–150 ms; static glyph `✻` under reduced
  motion. Elapsed time format like the terminal: `12s`, `1m 05s`, ticked by its own 1 s timer (the board's clock
  ticks only every 30 s). Timers run only while the spinner is shown.
- "New output item" is judged by item id against the ids present at send time, not by clock comparison.
- Exact prop names between PromptBox and Panel, the component's file name, and the CSS.
- Accessibility: the line gets `role="status"`; the glyph is `aria-hidden`.

## Risks to check

- `/compact` can take a minute and writes its output only at the end. If neither a hook nor Claude Code's own
  session status moves the session to `working` meanwhile, the 15 s backstop would drop the spinner mid-compaction.
  Acceptable, but worth confirming during review.
