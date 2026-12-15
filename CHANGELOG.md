# Changelog

All notable changes to 0v5rvi5w are listed here, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.4.0] - 2026-12-15

### Added

- "Restore last sessions?": after a restart, an empty board offers to resume the sessions that were open, all at once. Sessions ended on purpose (Quit, `/exit`) are not offered; sessions not seen for 7 days are forgotten.
- An optional second dictation engine, NVIDIA Nemotron, run locally by the service. The new Voice section of the Settings tab adds it on request (a download of about 480 MB onto your machine; neither the speech library nor the model is part of this package), chooses the engine, and removes it. It writes punctuation, is better with technical terms, and makes dictation work in browsers without on-device speech recognition. English only; Linux and macOS, x64 and arm64.
- Escape ends dictation at once and keeps the text written so far.
- A Settings tab, next to Sessions and Workspaces. It edits the three entries of `config.json` (default workspace, config folders, port). A changed default workspace or folder list applies at once; the tab says where `0v5rvi5w install` is still needed.

### Known limits

- The Nemotron engine was run in Chrome on Linux x64 only. Firefox, Safari and macOS are untried.
- Restoring sessions is covered by tests only so far; a real reboot on Linux and macOS is untried.

### Changed

- The theme choice and "group by workspace" moved from the top bar to the Settings tab. Stored choices are kept.

## [0.3.0] - 2026-12-14

### Added

- Voice input in the prompt box: click the microphone button, or hold Space for half a second, and speak. The text is recognised on your machine by the browser and is never sent by voice. Needs Chrome or Edge 139 or later.

### Known limits

- Voice input was tried in Chrome on Linux only. Firefox and Safari have no on-device speech recognition, so the microphone button is disabled there.
- Dictated text has no punctuation, and filler words such as "uh" are kept.
- Voice input follows the browser's language; there is no language setting.
- On Linux only GNOME on Wayland is supported. Other desktops and X11 are not (#50).
- On macOS, jump and new sessions work with Terminal.app and VS Code. Other terminal apps are only
  brought to the front (#16).
- The dashboard listens on loopback only; there is no remote access (#17).
- Only Claude Code sessions are shown (#18).
- It reads Claude Code's session registry and messaging socket, which are internal and may change
  between Claude Code versions.
- Open bugs: installer and `doctor` edge cases (#28), and two tests that failed once and passed
  on a rerun (#27).

## [0.2.0] - 2026-12-05

### Added

- Themes: green (the default), dark and light, chosen with the theme button in the top bar. The browser remembers the choice. (#44)
- Your own messages in the transcript have a left border and a tinted background. (#42)

### Changed

- The idle service uses less CPU: tmux is asked every 10 s, not every 2 s, while no browser tab is open. Measured with 12 idle sessions over 5 minutes: 1.97 s of CPU time, down from 3.23 s. (#39)

### Fixed

- `0v5rvi5w doctor` says in one line when the desktop is not GNOME on Wayland, instead of GNOME-only advice. (#38)
- `0v5rvi5w doctor` warns when `gnome-terminal` is a link to another terminal. (#37)
- `0v5rvi5w --help` and `-h` print the usage and exit with code 0. (#40)

### Known limits

These are the same as in 0.1.0.

- On Linux only GNOME on Wayland is supported. Other desktops and X11 are not (#50).
- On macOS, jump and new sessions work with Terminal.app and VS Code. Other terminal apps are only
  brought to the front (#16).
- The dashboard listens on loopback only; there is no remote access (#17).
- Only Claude Code sessions are shown (#18).
- It reads Claude Code's session registry and messaging socket, which are internal and may change
  between Claude Code versions.
- Open bugs: installer and `doctor` edge cases (#28), and two tests that failed once and passed
  on a rerun (#27).

## [0.1.0] - 2026-12-03

The first release: a local dashboard for Claude Code sessions, on Linux (GNOME on Wayland) and macOS.

### The board

- Every running session in three columns: Waiting, Working and Idle. Blocked sessions sort first.
- A finished session stays in Waiting until you have seen it.
- Each box shows the current action and how long it has run, the model, and a badge for background
  agents, commands and monitors.
- "Group by workspace" frames the boxes per folder. The tab title shows the Waiting count.
- Jump brings the session's terminal to the front: VS Code terminals and GNOME Terminal on Linux,
  Terminal.app, VS Code and the Claude Desktop app on macOS.

### Control from the panel

- A transcript of the selected session, with a spinner line while it works.
- Answer permission requests and questions.
- Send a prompt and interrupt a turn, for sessions in tmux or in a VS Code terminal.
- "Quit session" ends a session with `/quit`, after you confirm.
- "Message to session" for sessions without a terminal route, such as Claude Desktop sessions: the
  text arrives as a message from another session.

### Workspaces

- A tab that lists each folder with a running session: its sessions, git branch, changed files and
  file tree.
- Files open read-only with syntax highlighting, Markdown is rendered, and a changed file can be
  shown as its diff.
- File references in a transcript are links into this tab.

### New and resumed sessions

- "New session" starts a session in a new terminal window, in its own tmux session.
- "Resume…" brings back a closed session of a workspace.
- `0v5rvi5w claude` starts Claude Code in tmux from a terminal, so the panel can type into it.

### Remote Control

- "Remote Control" connects a session to claude.ai with `/remote-control`; the button then becomes
  an "Open on claude.ai" link.

### Install

- One tarball, installed with `npm install -g`. It holds the service, the web page, the hook
  scripts and the VS Code extension.
- `0v5rvi5w install` adds the hooks and the VS Code extension and starts the service at login
  (a systemd user unit on Linux, a launchd agent on macOS). `0v5rvi5w uninstall` removes them.
- `0v5rvi5w doctor` checks the install and prints a fix for each problem.

### Known limits

- On Linux only GNOME on Wayland is supported. Other desktops and X11 are not.
- On macOS, jump and new sessions work with Terminal.app and VS Code. Other terminal apps are only
  brought to the front (#16).
- The dashboard listens on loopback only; there is no remote access (#17).
- Only Claude Code sessions are shown (#18).
- It reads Claude Code's session registry and messaging socket, which are internal and may change
  between Claude Code versions. Tested with Claude Code 2.1.334 and 2.1.335.
- Open bugs: installer and `doctor` edge cases (#28), and two tests that failed once and passed
  on a rerun (#27).

[0.4.0]: https://github.com/slashben/0v5rvi5w/releases/tag/v0.4.0
[0.3.0]: https://github.com/slashben/0v5rvi5w/releases/tag/v0.3.0
[0.2.0]: https://github.com/slashben/0v5rvi5w/releases/tag/v0.2.0
[0.1.0]: https://github.com/slashben/0v5rvi5w/releases/tag/v0.1.0
