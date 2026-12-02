# Turn on Remote Control from the side panel (issue #15)

Status: approved
Date: 2026-12-02
Builds on: `2026-12-01-claude-ai-link-design.md` (#8, the link) and `2026-12-01-quit-session-design.md` (#5, the pattern)

## Intent

Connecting a session to Remote Control today means going to its terminal and running `/remote-control`.
The side panel should do it: one button that types the command into the session and, a moment later,
gives way to the "Open on claude.ai" link that #8 already shows.

## Goals

- A "Remote Control" button in the side panel header for a session that can be typed into and is not connected.
- Works while the session is idle and while a turn is working.
- The panel reports the outcome: the link appears, or a reason is shown with the way to finish in the terminal.
- `/remote-control` is never typed into a session that is already connected or connecting.

## Non-goals

- Disconnect. Claude Code has no command for it; it is an item in the status panel that `/remote-control`
  opens on a connected session. Driving that menu with arrow keys breaks silently if the menu changes.
- Driving the first-use confirmation dialog or the "Remote Control isn't connected." dialog. The panel
  sends the user to the terminal instead.
- A name argument (`/remote-control My Project`).
- A button on the board's boxes.
- Sessions without a typing route. The button is not shown.

## Anti-goals

- A second `/remote-control` on a connected session: it opens the status panel in the terminal and leaves
  a dialog sitting there.
- The command's Enter landing in an open dialog.
- A silent failure: a click after which nothing changes and nothing is said.
- Claiming "connected" on anything but the registry field.

## What was checked

On a throwaway session (Claude Code 2.1.334, tmux, the same paste-then-Enter sequence the service uses):

- Idle: the pasted `/remote-control` ran as a command, with no dialog. `bridgeSessionId` was in the
  registry file within one second.
- Mid-turn: same, within one second. The running turn was not interrupted and the command was not queued
  as a prompt.
- A second run while connected opened the status panel (Disconnect this session / Show QR code / Continue).
- Choosing Disconnect there set the registry field back to `null` at once.

From the Claude Code documentation, not tested (this account has already accepted Remote Control):

- Until the one-time confirmation is accepted, `/remote-control` opens a dialog (Enable Remote Control /
  Never mind) before connecting.
- When it cannot connect (not logged in to claude.ai, disabled by organization policy) it opens a dialog
  that says "Remote Control isn't connected." with a step to follow.
- Neither dialog is visible to the service. Both end in "the registry field did not appear".

Not tested: the VS Code typing route. It uses the same paste and Enter bytes; it is in the hand-verification list.

In the code:

- `SessionView.remoteUrl` is set from the registry entry's `bridgeSessionId` (`store.ts`); the registry is
  rescanned every second.
- `Quitter` (`quit.ts`) is the pattern: a class with injected `view`, `entry`, `typistFor`, `sleep`, `now`,
  a `running` set per key, and a `JumpResult` answer.
- The prompt route's rule for "safe to press Enter" is `state !== 'blocked'` and no asks (`typeInto` in `http.ts`).

## Approaches

1. **A connect route in the service that runs the whole sequence (chosen by Ben).** One call from the panel;
   the service checks, types, waits for the registry and answers. The "never twice" guard is in one place
   and holds across browser tabs.
2. **The panel sends `/remote-control` through the existing prompt route and watches for the link.** No
   service change, but the guard and the timeout live in each browser tab. Rejected.
3. **Option 1 plus Disconnect** by driving the status panel (Up, Up, Enter). Works today, fragile. Rejected.

## Design

### The panel

```
┌ session-name                                          × ┐
│ /path/to/folder                                         │
│ working  Opus 5.5   [Remote Control]   [Quit session] [Jump to terminal] │
└─────────────────────────────────────────────────────────┘

after a click:      working  Opus 5.5   Connecting…
connected:          working  Opus 5.5   Open on claude.ai
did not connect:    the button is back, and below the header line:
                    Remote Control did not connect. Finish in the terminal.
```

- The button sits where "Open on claude.ai" appears once connected (my call: one spot, two states).
- Shown only when `view.control !== 'none'` and `view.remoteUrl` is absent.
- Disabled, with the title "Answer the pending request first", while `view.state === 'blocked'` or the
  session has asks (the prompt rule).
- No confirmation step (my call: connecting is harmless and can be undone in the terminal).
- A click posts once and shows "Connecting…" in place of the button until the answer arrives.
- Success: nothing more to do; `remoteUrl` arrives on the view and the link shows. If the answer is ok but
  the view has not caught up yet, "Connecting…" stays until it does.
- Failure: the service's reason in the header's failure line (the one quit uses), until the next action.
  The "Jump to terminal" button is already next to it.
- The pending state is per panel; switching sessions does not carry it over. A second panel or tab that
  clicks during a connect gets `already connecting`.

### Service route

`POST /api/sessions/:key/remote`, behind `controlAllowed` like the prompt and quit routes, empty JSON body.
Answers `{ ok: true }` or `{ ok: false, reason }` (status 200 for a refusal), only after the sequence ends.

### The sequence

1. **Checks.** No such session → `session not found`. Already has `bridgeSessionId` → `ok` (nothing typed).
   Blocked or has asks → `answer the pending request first`. No typist → `no control route for this session`.
   A connect already running for this key → `already connecting`.
2. **Type.** `typist.prompt('/remote-control', stillClear)`, with `stillClear` being the prompt rule,
   re-checked before Enter. Its failure reason is returned as is.
3. **Wait.** Poll the registry entry for `bridgeSessionId`, at most 10 seconds (normally 1).
   Present → `ok`. The session is gone → `session not found`. Otherwise →
   `Remote Control did not connect. Finish in the terminal.`

- The input line is not cleared first (my call). Quit clears it with Ctrl+C, but mid-turn that would
  disturb the turn. Text left unsent in the terminal's input line is therefore sent together with the
  command, as a prompt; the same risk every prompt from the panel has. The timeout message covers it.
- After a timeout the per-key guard is released, so a later click types the command again. If a dialog is
  still open in the terminal the pasted text lands in it; accepted, the message has already sent the user
  to the terminal.
- A connect does not mark the session seen.
- The clock and the sleep are injected for tests.

### Security notes

- The route types one fixed string, only into a session the service can already type into, behind the
  same check as the prompt route, which can already send `/remote-control`.
- Connecting makes the session reachable from the user's own claude.ai account; nothing else is sent.

## Tests

- Sequence (fake typist, fake clock): not connected → types `/remote-control` once, field appears → ok;
  already connected → ok with nothing typed; each refusal in step 1; the typist's failure is passed on;
  `stillClear` is false when the session becomes blocked; timeout → the message; session gone while
  waiting; a second connect for the same key while one runs → `already connecting`, and a later one is
  accepted again.
- HTTP: the route refuses a request without the control headers; unknown key.
- Panel: button hidden without a control route; hidden when `remoteUrl` is set (the link shows);
  disabled while blocked; a click posts once and shows "Connecting…"; a refusal shows the reason and
  brings the button back; the link replaces "Connecting…" when `remoteUrl` arrives.

## To verify by hand

- Connect an idle and a working tmux session from the panel; the link appears and opens the session.
- Connect a session in a VS Code terminal.
- Click the button in two tabs at once; the terminal shows one connect and no status panel.

## Left to the builder

- Where the sequence lives (its own module beside `quit.ts`) and whether it shares helpers with `Quitter`.
- The button's styling within the existing header (quiet, like the link it turns into).
