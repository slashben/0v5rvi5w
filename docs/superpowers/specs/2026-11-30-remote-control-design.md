# 0v5rvi5w phase 2: control sessions from the side panel

Status: implemented
Date: 2026-11-30
Builds on: `2026-11-30-0v5rvi5w-design.md` (phase 1, implemented)

## Intent

Phase 1 shows what every Claude Code session is doing and lets you jump to its terminal. Most
visits to a terminal are short: approve a command, pick one of three options, type "continue".
Phase 2 lets you do those from the side panel, without leaving the board.

## Goals

From the side panel of a session you can:

1. Answer a permission prompt (allow, deny, and "always allow" where Claude Code offers a rule).
2. Answer a question Claude asked with options (`AskUserQuestion`), including a free-text answer.
3. Send a new prompt.
4. Interrupt a working session.

## Non-goals

- Starting new sessions from the UI.
- Remote machines.
- Editing a tool call before approving it (the terminal's "Tab to amend").
- Prompts or interrupt for sessions that are in neither tmux nor a VS Code terminal. They keep
  the answer buttons and the jump.
- Any use of the per-session messaging socket (see Approaches).

## Anti-goals

- A session must never behave worse because the dashboard exists. If the service is down, slow or
  buggy, every prompt still appears in the terminal exactly as today and can be answered there.
- The dashboard must never answer something you did not click. No auto-approve, no rules engine.
- A web page from the internet, open in the same browser, must not be able to approve a command
  or type a prompt.

## Constraints

- Sessions already running when phase 2 is installed must get the answer buttons without a
  restart. (Phase 1 verified that running sessions pick up hook changes.)
- The terminal stays a first-class place to answer. Whichever side answers first wins.
- Same stack and layout as phase 1: `packages/core`, `service`, `web`, `vscode-ext`; no new
  runtime dependencies unless unavoidable.
- tmux is optional. Nothing may require it.

## Approaches

Considered, with what a throwaway test on 2026-11-30 (Claude Code 2.1.332, tmux 3.8) showed:

| Approach | Verdict |
|---|---|
| **Hooks answer permissions and questions.** A blocking `PermissionRequest` hook waits for the panel and returns the decision. | **Chosen for all answers.** Tested: the terminal dialog still shows while the hook waits; a terminal answer wins if it comes first; a hook "allow" closes the dialog; a hook answer to `AskUserQuestion` via `updatedInput.answers` works. Structured, tied to the exact request, works on running sessions. |
| **tmux types into the session.** `tmux send-keys` to the pane running Claude. | **Chosen for prompts, interrupt and slash commands when the session is inside tmux.** Tested: prompt, Escape and `/status` all work. Counts as the user's own input. |
| **VS Code extension types into the terminal tab.** `terminal.sendText`. | **Chosen for the same three things when the session is in a VS Code terminal and not in tmux.** Not yet tested; first thing to verify in the build. |
| Per-session messaging socket | Rejected. Plain text is ignored and the wire format is undocumented; messages arrive as "from another session", never as the user's consent. |
| Typing permission answers as keys ("1", "2") | Rejected. Lands on whatever is on screen at that moment. |
| Channels, Remote Control, owning sessions via the SDK, `TIOCSTI` | Rejected: launch flag and preview status; no local interface; loses the terminal UI; blocked by the kernel. |

Ben picked the mix: hooks for answers everywhere, tmux where available, VS Code typing as the
fallback.

## Design

### 1. Answering through a blocking hook

**Hook.** `PermissionRequest` gets a second, blocking script, `ask.sh`, beside `hook.sh`. The
existing async entry for `PermissionRequest` is replaced by it (one entry per event stays the
rule; the other nine events are unchanged).

- `ask.sh` posts the hook payload to `POST /ask?ppid=$PPID` and waits. On HTTP 200 it prints the
  response body (the hook decision JSON). On anything else, including connection failure, it
  prints nothing. It always exits 0. With no output Claude Code keeps its normal terminal dialog.
- If the service is unreachable the script must return within about 0.5 s and append the event to
  the spool, as `hook.sh` does today.
- The hook entry is not `async`, and has a long timeout (proposed: 24 h, with the same limit on
  the HTTP request). A session can wait a long time; an expired hold simply means the buttons
  disappear and the terminal dialog remains.

**Service.** A new `asks` component holds open `/ask` requests.

- On arrival: match the session as `/hook` does, feed the payload into the store as the
  `PermissionRequest` event (so phase 1 state logic is unchanged), and register a pending ask:
  `{ id, sessionKey, tool, input, suggestions, agentId, at }`.
- The pending ask is published with the session, so the panel can render it.
- It is released with **no decision** (HTTP 204) when the store clears that session's matching
  block for any phase 1 reason (the tool ran, a new prompt, stop, session end), when the client
  closes the connection, or at service shutdown.
- It is released with a **decision** (HTTP 200) when the panel answers.
- One session can have several pending asks (subagents). The panel shows them in arrival order.

**Decisions returned** (shape as documented for `PermissionRequest`):

- Allow: `{"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{"behavior":"allow"}}}`
- Always allow: the same with `updatedPermissions` set to the chosen entry of the payload's
  `permission_suggestions`. Only suggestions of type `addRules` and `addDirectories` are offered
  as buttons; `setMode` suggestions are not offered. (My call: a mode switch is too big for a
  button in a side panel.)
- Deny: `"behavior":"deny"` with an optional message typed in the panel.
- Question: `"behavior":"allow"` with
  `updatedInput: { questions: <original>, answers: { "<question text>": "<label or free text>" } }`.

**What the panel shows.** The tool name and a readable rendering of the input (command for Bash,
path for file tools, clipped JSON otherwise), then the buttons. For a question: one group per
question, options as buttons with their descriptions, a free-text field, and a Submit button when
there is more than one question or a multi-select.

To verify during the build, with the stated fallback if it fails:

- Whether `PermissionRequest` fires for `AskUserQuestion` in every permission mode (it did in
  default mode). Fallback: a blocking `PreToolUse` hook matched to `AskUserQuestion` only.
- The answer format for multi-select questions. Fallback: no buttons for multi-select; jump.
- `ExitPlanMode`: show Allow/Deny only if a plain allow works; otherwise no buttons; jump.
- Whether Claude Code closes the hook's connection when the terminal answers first. If it does,
  that is a better "resolved" signal than phase 1 has, and fixes the known case where a box stays
  in Waiting after a terminal deny.

### 2. Typing: prompts, interrupt, slash commands

Each session gets a **control route**, recomputed with the registry scan and published with the
session: `tmux`, `vscode` or `none`.

- `tmux`: the session's process is in a tmux pane on the default tmux server. Detection: compare
  the terminal of the `claude` process with `tmux list-panes -a` (`pane_tty`). tmux wins over
  `vscode` when both apply.
- `vscode`: the extension reports a terminal whose process is the session or one of its
  ancestors (the phase 1 jump match).
- `none`: everything else, and background sessions.

Phase 1's jump and seen-on-focus walk up from the session process, which inside tmux leads to the
tmux server; for a tmux session they follow the terminals of the attached tmux clients instead
(`list-clients`), and jump to a detached tmux session fails with an `attach` hint.

A small `Typist` interface with two implementations hides the route:

| Action | tmux | VS Code |
|---|---|---|
| Send prompt | paste the text into the pane as a bracketed paste, then Enter | `sendText` of the text wrapped as a bracketed paste, then carriage return |
| Interrupt | `send-keys Escape` | `sendText` of ESC |

- Bracketed paste keeps multi-line prompts in one message. A prompt starting with `/` is sent the
  same way; slash commands need nothing special.
- The service resolves the `tmux` binary at install time and records the path, because the
  systemd unit's PATH may not contain it.
- The VS Code route adds one message pair to the extension protocol: `{type:'type', id, pid,
  text}` answered by `{type:'typed', id, ok}`, following the existing `show`/`shown` pair.
- If the VS Code route fails verification in the build (text does not submit cleanly), stop and
  ask Ben; do not substitute another mechanism.

**Rules in the panel.**

- The prompt box is disabled while the session is blocked or has held requests, because typed
  text would land in a dialog. This holds even after a panel answer, while the approved command is
  still starting: a dialog can open with no hook the service could track. The hint says to answer first.
- Sending to a working session is allowed; Claude Code queues it.
- Interrupt is enabled while the session is working, and in the case described in the next rule.
- After a panel answer the session stays blocked until the tool finishes; until a new request
  or dialog arrives it is not waiting for an answer, so Interrupt is enabled then (prompts still wait).
- The pending-request check is repeated right before the submitting Enter; if a dialog opened
  during the paste, Enter is not sent and the prompt fails with a reason.
- Route `none`: the prompt box is replaced by the existing jump button and a one-line reason.
- A successful answer, prompt or interrupt marks the session seen.
- Failures show inline in the panel with the reason, like jump failures today. Nothing retries
  on its own.

**Panel sketch.**

```
┌ api-refactor ─────────────── WAITING ┐
│ …last transcript messages…           │
│                                      │
│ ▌Permission: Bash                    │
│   npm run migrate                    │
│  [Allow] [Always allow …] [Deny]     │
│                                      │
│ > type a prompt…          [Send] [■] │
│ control: tmux                        │
└──────────────────────────────────────┘
```

Matrix styling as in phase 1. Enter sends, Shift+Enter makes a new line.

### 3. The tmux wrapper

`0v5rvi5w claude [claude arguments…]` starts Claude Code inside its own new tmux session and
attaches to it. Every argument after `claude` is passed to Claude Code unchanged. It is a convenience; any tmux pane running `claude` is detected the same way.

- The session gets the calling shell's full environment and working directory (so the right
  `CLAUDE_CONFIG_DIR`), even when a tmux server is already running under other settings.
- Session options set for that tmux session only, never the user's global tmux config: mouse on,
  50 000 lines of history, status bar off.
- It runs `claude` directly, without tmux, when stdin or stdout is not a terminal, when the
  arguments contain `-p`/`--print`, `-v`/`--version`, `-h`/`--help` or `--bg`/`--background`, or
  when the first argument is a Claude Code subcommand (`mcp`, `agents`, `doctor`, …).
- If already inside tmux, it just runs `claude` with the arguments.
- If tmux is not installed, it says so and runs `claude` directly.
- The tmux session ends when Claude exits.
- `install` does not create a shell alias. The README shows how to add one.

### 4. HTTP interface

New routes, all under the existing local-only server:

| Route | Body | Result |
|---|---|---|
| `POST /ask?ppid=N` | hook payload | held; 200 + decision JSON, or 204 |
| `POST /api/sessions/:key/answer` | `{askId, behavior:'allow'|'deny', suggestion?:number, message?:string, answers?:{[question]:string}}` | `{ok}` or `{ok:false, reason}`; an unknown or already released `askId` is a failure, not a silent success |
| `POST /api/sessions/:key/prompt` | `{text}` | `{ok}` or `{ok:false, reason}` |
| `POST /api/sessions/:key/interrupt` | none | `{ok}` or `{ok:false, reason}` |

The session view gains `control` and `asks` fields.

### 5. Protecting the control routes

Phase 1 accepts any request whose `Host` and `Origin` are local, and allows a missing `Origin`.
That was enough for a read-only board. For `answer`, `prompt` and `interrupt`:

- `Origin` must be present and equal to the service's own origin (scheme, host and port).
- A custom header (`X-0v5rvi5w: 1`) is required, so a cross-site form post cannot reach them.
- Body must be JSON with the JSON content type.

`/ask` and `/hook` are called by scripts, carry no `Origin`, and stay as they are, except that they and the `/ext` WebSocket upgrade refuse any request carrying an `Origin` header, since only a web page sends one.

My call, changed from what I first told Ben: no secret token. The page is served by the same
service without login, so a token would be readable by anything that can already reach the
port; the exact-origin check is what stops a foreign web page. Accepted limit: another user
account on the same machine can reach the port. This is a single-user laptop.

### 6. Install and uninstall

- `install` writes `ask.sh` next to `hook.sh`, updates the hook entries in both config
  directories (same backup and replace-ours logic as phase 1), records the tmux path, and
  rebuilds and reinstalls the VS Code extension.
- `install --dry-run` shows the new entries.
- `uninstall` removes both entries and leaves `ask.sh` as a no-op stub, as it does for `hook.sh`.

## Testing

Unit tests in the phase 1 style (Vitest, recorded payloads): ask lifecycle (hold, answer, release
on each clearing event, client disconnect, unknown id), decision JSON for each button, route
detection, both typists against fakes, the origin and header checks, `ask.sh` behaviour with the
service up, down and slow, the panel states.

Manual acceptance, run by Ben after install:

1. A Bash permission in a running, non-restarted session: buttons appear; Allow works; the
   terminal dialog closes.
2. The same, answered in the terminal: the buttons disappear.
3. Deny with a message; "Always allow" with a rule suggestion.
4. A question with three options answered from the panel; one answered with free text.
5. Prompt and interrupt in a tmux session started with `0v5rvi5w claude`.
6. Prompt and interrupt in a VS Code terminal with two VS Code windows open; the text lands in
   the right tab.
7. Stop the service; a permission prompt behaves exactly as without the dashboard.

## Left to the builder

- File and module layout within the packages, names of internal types.
- How the tool input is rendered in the panel beyond the three cases named.
- The exact tmux commands for the bracketed paste.
- Whether `asks` lives in the store or beside it, as long as phase 1 state logic is not forked.

## Findings 2026-11-30 (after approval, before the plan)

The four "to verify during the build" items in section 1 were tested with the same harness
(Claude Code 2.1.332). They are now settled as follows and the plan builds on them:

- **Questions in other permission modes.** `PermissionRequest` fires for `AskUserQuestion` in
  default and auto mode. Bypass mode was not tested (starting it needs a consent dialog). No
  `PreToolUse` fallback is built: when no request arrives, the panel shows no buttons and the
  jump remains.
- **Multi-select answers.** The selected labels joined with `", "` as one string work.
- **Plan approval (`ExitPlanMode`).** A plain allow does not close the terminal dialog. So the
  service does not hold these requests and the panel shows no buttons for them; jump.
- **Terminal answers first.** Claude Code does not stop the waiting hook or close its
  connection. The hold ends only through the release rules in section 1, so the phase 1 case
  "box stays in Waiting after a terminal deny" is unchanged.
