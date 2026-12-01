# Quit a session from the side panel (issue #5)

## Intent

Ending a session today means jumping to its terminal and quitting there. The side panel should do it: a
"Quit session" button that asks for confirmation, ends the session by typing `/quit` into it, and says so
if the session is still running afterwards.

## Goals

- A "Quit session" button in the side panel, with a confirmation step.
- Works when the session is idle and when a turn is running (the turn is interrupted first).
- Uses the existing typing routes (tmux and the VS Code extension).
- The panel reports the outcome: the box disappears, or a reason is shown.
- The sequence completes in the service even if the panel or the browser tab is closed after the click.

## Non-goals

- Quitting a session that is waiting for an answer (a permission request or a question is open). Refused.
- Quitting a session without a typing route. The button is not shown.
- Closing the VS Code terminal tab after the session ends. It stays open; a possible follow-up
  (needs a new extension message and an extension release).
- Ending a session by signalling its process.
- Quitting several sessions at once, or from the board's boxes.

## Anti-goals

- `/quit` submitted as an ordinary prompt because other text was already in the input line.
- A quit that lands its Enter in a dialog (the existing "still clear" check before Enter applies).
- A session ended without the confirmation step.
- A silent failure: a click after which the box simply stays, with no message.

## What was checked

On a throwaway session (Claude Code 2.1.333, tmux, the same paste-then-Enter sequence the service uses):

- Esc right after a prompt is submitted, before any output, puts the prompt back in the input line.
  A pasted `/quit` would then be appended to it. So the input line must be cleared first.
- Ctrl+U clears only the current line of a multi-line input. Ctrl+C clears the whole input, and shows
  "Press Ctrl-C again to exit" for a moment. 1.5 seconds later that notice was gone.
- Esc mid-response → Ctrl+C → 1.5 s → paste `/quit` → Enter ended the session, and the tmux session with it.
  The command menu that appears on the pasted `/quit` ("/exit (quit)") did not get in the way.
- `/quit` already goes through the prompt box today (issue #2).

In the code:

- States are `working | blocked | done-unseen | idle`. After an Esc interrupt no hook arrives; for a hooked
  session the tracked state leaves `working` only after the registry has said `idle` for more than 5 seconds
  (`reconcile` in `packages/core/src/state.ts`, evaluated on the 1-second refresh). The registry entry's own
  `status` (`store.entry(key).status`) changes at the next 1-second scan, so the sequence waits on that instead.
- After a permission is approved from the panel the state stays `blocked` until the tool finishes, with
  `awaitingAnswer` false. The interrupt route treats that as interruptible; the prompt route refuses it.
- `typeInto` in `http.ts` holds the prompt gating: a prompt is refused while the session is blocked or has
  asks, and `stillClear` is re-checked right before Enter.
- `Typist` (`control.ts`) has `prompt` and `interrupt`; tmux sends keys with `send-keys`, VS Code through
  `hub.type(pids, text)`.
- A session leaves `store.views()` when its registry entry goes away or a matching end hook arrives, but after
  an end hook the next refresh adds it back while the process is still alive. So absence from the views is not
  proof of an end; the process being gone is (`procStartOf(pid)` in `registry.ts` no longer returns the entry's `procStart`).
- `Board` renders the panel only while the open session's view exists, so the panel closes by itself when the session ends.

Not checked: Ctrl+C sent to a VS Code terminal through the extension (`sendText('\x03', false)`). It is the same
byte a keypress sends, so it is expected to work. It is in the hand-verification list.

## Approaches

1. **One quit route in the service that runs the whole sequence (chosen by Ben).** The panel makes one call;
   the service interrupts, waits, clears, types `/quit`, waits for the session to end, and answers. Finishes
   even if the panel closes; the checks sit beside the prompt gating.
2. **The panel runs the sequence with the existing routes.** No service change, but a closed panel leaves a
   session interrupted and not quit, and the timing lives in the browser. Rejected.
3. **Signal the process.** Works in any state and without a typing route, but is not what the issue asks for and
   a clean shutdown on SIGTERM was not verified. Rejected.

Ben also chose: quit is allowed while idle and while working; blocked is refused.

My call on a case that choice leaves open: a session that is `blocked` with nothing waiting for an answer
(an approved tool is still running) counts as working, as it does for the interrupt button. "Running" below
means `working`, or `blocked` with `awaitingAnswer` false and no asks. "Waiting for an answer" means `awaitingAnswer`
true or any asks.

## Design

### The panel

```
┌ session-name                              × ┐
│ /path/to/folder                             │
│ idle  Opus 5.5   [Quit session] [Jump to terminal] │
└─────────────────────────────────────────────┘

after a click, the two buttons are replaced by:
  Quit this session?                 [Cancel] [Quit]
  (while running:) A turn is running; it will be interrupted.
```

- "Quit session" sits in the panel header next to "Jump to terminal". (My call: the header holds the session-level
  actions; the prompt box is for input.)
- Shown only when `view.control !== 'none'` (same rule as the prompt box).
- Disabled, with the title "Answer the pending request first", while the session is waiting for an answer.
- A click shows an inline confirmation in the header (my call: inline, not a browser `confirm()`, which blocks
  the page and cannot be styled or tested as easily). "Quit" sends the request; "Cancel" restores the buttons.
- While the request is pending the confirmation shows "Quitting…" and both buttons are disabled.
- Success: nothing to do; the box and the panel disappear when the session leaves the board.
- Failure: the service's reason is shown in the header's failure line and the buttons return. A failure
  stays until the next action (my call: unlike the 6-second jump failure, this one must not be missed).
- If the panel is switched to another session the confirmation does not carry over (the panel is keyed by session).

### Service route

`POST /api/sessions/:key/quit`, behind `controlAllowed` like the prompt route, empty JSON body.
Answers `{ ok: true }` or `{ ok: false, reason }` (always status 200 for a refusal), only after the sequence ends.

### The sequence

1. **Checks.** No such session → `session not found`. Waiting for an answer → `answer the pending request first`.
   No typist → `no control route for this session`. A quit already running for this key → `already quitting`.
   The entry's `pid` and `procStart` are remembered here; "ended" below always means this process.
2. **Interrupt, if running.** `typist.interrupt()`, then wait until the registry entry's `status` is `idle`,
   at most 10 seconds (normally 1 to 2). Not idle in time → `the session did not stop working`. The session
   started waiting for an answer → `answer the pending request first`.
3. **Clear the input line.** A new `Typist.clearInput()` sends Ctrl+C (tmux: `send-keys C-c`, after the same
   pane check as the other keys; VS Code: `\x03`). Then wait 1.5 seconds so the "press again to exit" notice lapses.
   This runs in the idle case too: text left in the terminal's input line would otherwise be sent with `/quit`.
4. **Type `/quit`.** `typist.prompt('/quit', stillClear)`. Its failure reason is returned as is. `stillClear` here is:
   the registry status is `idle` and the session is not waiting for an answer. (The prompt route's rule, "not
   blocked at all", cannot be used: after the interrupt of an approved tool the tracked state stays `blocked`
   for about 5 more seconds.)
5. **Wait for the end.** Until the process is gone (the pid no longer has the remembered start time), polled,
   at most 10 seconds. Still alive → `/quit was sent, but the session is still running`.

- If the process is gone at any step, the answer is `ok`.
- If the session starts working again between steps 2 and 4 (someone typed in the terminal), the prompt is
  still sent; Claude Code queues it. Accepted: the 10-second wait then reports "still running".
- The waits poll; the clock, the sleep and the process check are injected for tests.
- The session is not marked seen by a quit.

### Security notes

- The route can only end a session, and only one the service already can type into. It sits behind the same
  check as the prompt route, which can already send `/quit`.

## Tests

- Typists: `clearInput` sends `C-c` to the pane (and refuses a changed pane); the VS Code one sends `\x03` and
  maps no reply to "VS Code did not respond".
- Sequence (fake typist, fake clock, fake process check): idle → clear, `/quit`, process gone → ok, with no
  interrupt; working → interrupt first, then the rest; blocked with an approved tool running → treated as working;
  each refusal in step 1; the timeouts and their reasons; waiting for an answer after the interrupt; process gone
  mid-sequence → ok; the session absent from the views while the process lives is not a success; a second quit for the same key while one runs → `already quitting`, and a
  later one is accepted again; the order of keys is interrupt, clear, paste, Enter.
- HTTP: the route refuses a request without the control headers; unknown key.
- Panel: button hidden without a control route; disabled while waiting for an answer, enabled while an approved tool runs; click shows the confirmation and sends
  nothing; Cancel restores; Quit posts once; the working-state line; a refusal shows the reason and restores the buttons.

## To verify by hand

- Quit an idle and a working wrapper session from the panel; the terminal window closes with the tmux session.
- Quit a session whose input line holds unsent text.
- Quit a session in a VS Code terminal (Ctrl+C through the extension).

## Left to the builder

- Where the sequence lives (a function beside `typeInto`, or its own module) and how it waits on the store.
- Whether the confirmation is its own component.
- The button's styling within the existing theme (a quiet, destructive-looking button).
