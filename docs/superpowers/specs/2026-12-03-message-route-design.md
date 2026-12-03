# Message route and Desktop jump: sessions that have no terminal route

Date: 2026-12-03. Status: waiting for Ben's approval.

## Why

Claude Desktop sessions show on the board but have no prompt box. Prompts are typed into a terminal
through tmux or the VS Code extension; a Desktop session has no terminal (the app holds the process's
stdin and stdout), so its route is `none`. Ben wants to prompt these sessions from the panel, and to jump
to them: jump matters for usability and today has nothing to raise.

## What was found (experiment, 2026-12-03, macOS, Claude Code 2.1.334 and 2.1.335)

Every Claude Code session listens on a local socket for messages from other sessions:

- Registry entry (`<configDir>/sessions/<pid>.json`): `messagingSocketPath`, `peerProtocol: 1`,
  `entrypoint` (`claude-desktop` for the app, `cli` for a terminal).
- Key file beside it: `<pid>.<hash>.key`, mode 0600, JSON `{"peerToken":"<hex>","procStart":…,"pidDomain":…}`.
- Protocol: newline-delimited JSON. First line `{"type":"auth","token":"<peerToken>"}`, then
  `{"type":"user","message":{"content":"<text>"},"from":"<label>","session_id":"<sessionId>"}`.
  Nothing is written back. A connection that does not authenticate is closed by the session.
- One test message to an idle Desktop session was queued, ran as a turn and was answered; the Stop hook ran.
- The session's Claude sees the text wrapped as "Another Claude session sent a message: …", with a note
  that it is not typed by the user and cannot approve a pending prompt or change permissions. The Desktop
  app shows it as a bubble "message from another session".
- The receiver skips slash-command handling for these messages. No socket message interrupts a turn.

This is undocumented and read out of the binary; it can change in any release.

Jump, tried by hand on this Mac with Ben watching:

- A Desktop session's registry entry has `hostSessionId` (`local_…`), the app's own id for the session.
- The app handles `claude://code/continue?session=<hostSessionId>` (the id must match
  `^local_[A-Za-z0-9-]{1,64}$`).
- The link alone, sent three times while the app was in the background, did nothing and logged nothing.
- `open -b com.anthropic.claudefordesktop`, then the link one second later, brought the app forward and
  switched it to the session. It worked on the second try of that sequence; why the first try and the
  earlier sends did not is not known.

## Goals

- A session with no tmux and no VS Code route, and a usable socket and key, gets a route `message`.
  Ben chose this scope: any such session, not only Desktop ones.
- The panel makes clear this is not a standard prompt: the box is labelled "Message to session", with a
  note that it arrives as a message from another session and that slash commands do not work.
- Jump for a Desktop session raises Claude Desktop and opens the session in it.

## Non-goals

- Interrupt, "Quit session", "Remote Control" and slash-command completion on this route: hidden.
- Reading replies or delivery status from the socket.

## Anti-goals

- The message route replacing tmux or VS Code where one of those works. They stay preferred.
- A session behaving worse because of a failed send: every failure is a reason shown in the panel.
- The token appearing in a log, an error text, the API or the page.

## Approaches considered

1. **Messaging socket (chosen).** Reaches the running session without touching the app. Weaker than a
   typed prompt and undocumented.
2. **Drive Claude.app's window with macOS Accessibility.** Behaves like typing, but steals focus, needs a
   permission, is fragile and can type into the wrong session. macOS only.
3. **`claude://` deep link.** Starts a new session with a prompt or opens one; cannot send to a running one.
4. **A second `claude -p --resume` process.** Two writers on one transcript; the app does not show the turn.

Ben picked 1 after seeing the test message in the app: "not ideal, but better than the other options".

## Design

- **Core:** `ControlRoute` gains `'message'`.
- **Registry (`registry.ts`):** keep `messagingSocketPath`, `peerProtocol` and `entrypoint` on the entry.
- **Route (`control.ts`):** order is tmux, VS Code, then `message` when `kind` is not `bg`,
  `peerProtocol === 1`, the socket path is absolute and ends in `.sock`, and a key file for the pid exists
  in the same `sessions` folder. Otherwise `none`, as today.
- **Sender (new file):** reads the key at send time, checks its `procStart` against the entry, connects,
  writes the two lines, waits a short moment and ends. Time-boxed. If the session closes the connection
  first, the result is "the session refused the message". `from` is `0v5rvi5w`.
- **HTTP (`http.ts`):** the prompt route uses the sender for `message`; same `controlAllowed`, length limit
  and "answer the pending request first" rule. Interrupt on this route answers with a reason.
- **Web:** for `message`, the box is titled "Message to session" with the note above; no slash completion,
  no interrupt, quit or Remote Control buttons.
- **tmux hint (my call):** a plain-terminal session without tmux keeps the "install tmux" hint next to the
  message box, since tmux gives the full route.
- **Jump (`jump.ts`), macOS:** for an entry with `entrypoint` `claude-desktop`, raise the app by bundle id,
  then open the session link when `hostSessionId` has the expected shape. Both with argument arrays, no
  shell. Raising alone counts as success; the link is best effort, since the app may ignore it. Ben's
  decision: do both.
- **Jump on Linux:** not built. Claude Desktop is not on Linux today; `jump.ts` is unchanged. (Changed
  while planning; the first version of this doc proposed `xdg-open`.)
- **Docs:** README route table gets a `message` row and its limits, and the jump section a Desktop line.

## To check while building

- A message sent while the session is working (the code queues it for the next turn).
- That the board shows Working after a send; whether `UserPromptSubmit` fires for these messages is unknown.
- A session that holds peer messages for approval (seen in the code, not reproduced).
- Linux: the socket is under `$XDG_RUNTIME_DIR/cc-socks`; not tried.
- Jump: how long to wait between raising the app and the link, and whether one send is enough.

## Left to the builder

File and function names, the wait and time-box values, the note's exact wording, test layout (a fake
socket server in a temp directory; no real sessions).
