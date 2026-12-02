# README for the packaged install, with an animated demo (#22)

## Intent

The README is written for someone who builds from a clone. Since #19 the
product is installed from one tarball, and since #20 and #21 it has a
`doctor` command and a proven install path. A newcomer must learn in the
first lines whether it works on their machine, then install it, check it,
and later upgrade or remove it, using the `0v5rvi5w` command only.

The picture at the top is a static screenshot of an older UI. Ben wants an
animated GIF instead that shows the board in action: a prompt is sent to a
session from the panel and sessions change state.

## Goals

- A reader on a supported machine gets from the top of the README to a
  working, checked install without reading anything else.
- A reader on an unsupported machine finds that out in the first screen.
- Every command and message quoted in the README matches the build on
  `main` (2f313ba).
- A GIF at the top, produced by a script that can be run again for later
  releases, showing no real user, workspace or session name.

## Non-goals

- No change to product behaviour. If writing the README shows a bug, it is
  filed, not fixed here.
- No release, changelog or tag: that is #23.
- No split into several documentation pages. One README; the tarball ships it.
- The demo script is not run in CI.

## Anti-goals

- A README that promises what was not tested (macOS install, a Claude Code
  version nobody ran).
- A demo that touches Ben's own install, his running sessions, his tmux
  server, his Claude account, or his real `~/.claude*` folders.
- A GIF made of mocked pictures. Everything in it is the real page talking
  to the real service; only the agent on the other end is a stand-in.

## Constraints

- Ben's install must not be started, restarted, upgraded or written to.
  Port 4777 is his; the demo uses another port.
- The repo is public. Before pushing, scan the diff and read every frame
  source (folder names, session names, prompts, paths, the user name in
  paths) for private data.
- Work happens in the worktree `.worktrees/readme-packaged`, branch
  `docs/readme-packaged`.
- No AI attribution in commits or the pull request.

## Approaches

1. **Stand-in agents in tmux, real page driven by headless Chrome (chosen).**
   The prompt travels the real path: panel, service, tmux pane. Repeatable.
2. **Hook events posted on a timer, no stand-in process.** Simpler, but a
   session with no terminal route has no prompt box, so the GIF could not
   show a prompt being sent.
3. **Record real Claude sessions (in the VM).** Real end to end, but spends
   prompts on Ben's sign-in and must be redone by hand each time.

Ben chose 1 and asked for the animated GIF.

## Part 1: the README

### Order of sections

1. Title, one paragraph of what it is, the GIF.
2. **What works**: a short block, before anything else.
3. **Requirements**
4. **Install**, ending with **Check it works**
5. **Upgrade**
6. **Uninstall**
7. Using it, Control from the panel, Configuration, Where state lives, How
   it works: the existing text, corrected where it is stale.
8. **Troubleshooting**, led by `0v5rvi5w doctor`.
9. **Development**, now holding the build-from-source steps.

### What each new or changed section says

**What works.** Linux with GNOME on Wayland. macOS support is partial
(sessions are shown; there is no installer yet) and full support is coming
(#16). Not supported: other desktops, X11.
Tested on Ubuntu 24.04 with the Claude Code version read from the VM (see
"Left to the builder"). It reads an internal Claude Code file format (the
session registry) that may change between Claude Code versions.

**Requirements.** Required: Node 18 or newer with npm; `curl` (the hooks
use it); Claude Code. Recommended: tmux 3.2 or newer, with what is lost
without it: no prompt or interrupt from the panel for terminal sessions, no
"New session", "Resume…", "Quit session" or "Remote Control" for them
(the builder confirms this list against the code). Needed for jump: the
Window Calls GNOME extension, with a link to its page
(`https://extensions.gnome.org/extension/4724/window-calls/`, to be
verified) and the install line that `doctor` prints; VS Code for sessions
in its integrated terminal. For "New session" and "Resume…":
`gnome-terminal`, and `zenity` for "Browse…". Optional: `git`.

**Install.**

```
npm install -g https://github.com/slashben/0v5rvi5w/releases/download/v0.1.0/0v5rvi5w-0.1.0.tgz
0v5rvi5w install --dry-run   # preview
0v5rvi5w install
```

With the note: where the global npm folder is not writable, either use
`npm install -g --prefix ~/.local …` (and have `~/.local/bin` on the PATH)
or `sudo npm install -g …`. The prefix form comes first: it is the one every
check of #21 ran. The sudo form (root installs the package, the user runs
`0v5rvi5w install`) has not been run; it is run once in a container, the
way `scripts/container-check.sh` works, before the README names it. If it
fails, the README names the prefix form only and the failure is filed. The existing list of what install changes
stays, corrected: the unit runs the installed package; it records where
`tmux` and `claude` are; the backup rule from #21.

**Check it works.** `0v5rvi5w doctor`; follow each fix it prints until no
`FAIL` and no unwanted warning is left; then open http://127.0.0.1:4777.
Includes the Window Calls command and that GNOME shows its own dialog.

**Upgrade.** `npm install -g <new tarball URL>`, then `0v5rvi5w install`.
Also: run `0v5rvi5w install` again after `claude` or `tmux` move. The
one-line upgrade note inside "Control from the panel" goes away.

**Uninstall.** `0v5rvi5w uninstall`, then `npm uninstall -g 0v5rvi5w`, in
that order. What is left and how to delete it, from the #21 results.
Uninstalling does not close terminals or end sessions.

**Using it and after.** Replace every
`node /path/to/0v5rvi5w/packages/service/dist/cli.js …` with `0v5rvi5w …`,
drop the `npm link` note, and add to the jump text that a VS Code window
needs a folder open.

**Development.** The clone, `npm install`, `npm run build`, `npm run pack`,
tests, the check scripts, and how to regenerate the GIF.

### Checking the README

- Each quoted command, message and file path is checked against the source
  on the branch, not from memory.
- The install, doctor, upgrade and uninstall lines are the ones the
  container and VM checks of #21 ran. The one new claim is the sudo form,
  checked as described under Install.
- The release URL cannot be checked before #23. #23 already has the task to
  install from it once.

## Part 2: the demo and the GIF

### What the GIF shows

15 to 20 seconds, looping, about 1200 px wide, under 3 MB:

1. The board with four or five sessions spread over Waiting, Working, Idle.
2. A click on an idle session opens its panel. A prompt is typed and sent.
3. The box moves to Working; the spinner line and tool lines appear in the
   transcript.
4. The session asks for a permission and moves to Waiting. "Allow" is
   clicked in the panel; it returns to Working.
5. The panel is closed with a click on the board. The turn ends and the box
   moves to Waiting as finished. Meanwhile another session changes column
   by itself.
6. A click on the finished box opens it again; it counts as seen and moves
   to Idle.

Steps 5 and 6 differ from the storyboard Ben approved: a finished session
whose panel is open in a focused page counts as seen at once
(`packages/web/src/Panel.tsx`), so with the panel open the box would go
straight to Idle. Closing the panel first shows the real rule.

It replaces `docs/images/dashboard.png` at the top of the README. The PNG
is removed.

### How it is made

A script under `scripts/demo/`, run by hand, that:

- Builds nothing itself; it expects `npm run build` to have run and says so
  if `packages/service/dist/cli.js` is missing.
- Starts `0v5rvi5w serve` from the worktree on a spare port, with a
  temporary home, config, state and tmux socket folder, so the service
  sees only invented Claude config folders and its own tmux server.
- Starts stand-in agents in tmux panes on that private server, each in an
  invented folder (for example `~/demo/webshop`). A stand-in writes its
  session registry file and transcript in the format the service reads,
  waits for typed input, and sends hook events through the project's own
  `hook.sh` and `ask.sh` (with the demo port filled in), following a small
  script of steps with pauses.
- Drives headless Chrome (the installed `google-chrome`) through the real
  page: clicks, typing in the prompt box, "Allow". Records frames and turns
  them into the GIF with `ffmpeg`.
- Tears everything down: service, tmux server, temporary folders, also
  when it fails halfway.

Invented names only: folders, session names, prompts, transcript text,
model names as the real UI shows them. Paths must not show the real home folder or a
temporary folder path.

### Checking the demo

- The script's small pure parts (registry file and transcript writers, the
  step timeline) get unit tests. The recording run is checked by a person.
- Before commit, every distinct frame is looked at for private data and
  for anything that looks broken.
- After the run: Ben's service still answers on 4777 with the same start
  time, his tmux server has no new session, and nothing under his real
  home was written (the script uses no path outside its temporary folder
  and the output file).

## My calls (not decisions Ben made)

- `puppeteer-core` as a root dev dependency drives Chrome. It downloads no
  browser and is not in the tarball.
- macOS wording, as Ben gave it: support is partial and full support is
  coming, with the issue number.
- The tested Claude Code version is read from the VM (`vagrant resume`,
  `claude --version`, `vagrant suspend`); the VM stays otherwise untouched.
  The #21 results did not record it and Claude Code updates itself, so the
  VM's version now is the nearest record; the README says "tested with"
  that version. If the VM does not resume, the README names 2.1.334, the
  version on Ben's machine, where the development build runs daily.
- The demo service gets `OVERVIEW_CLAUDE` set to a harmless stub, so it
  never starts a real `claude` (it would otherwise run one to list slash
  commands). The GIF shows no slash-command suggestions.
- Steps 5 and 6 of the storyboard, and the sudo check, as described above.
- The GIF replaces the PNG; no static fallback is kept.
- The stand-ins use the project's real hook scripts, not direct HTTP
  calls, so the demo also exercises them.

## Left to the builder

- The stand-in's language and step format; how frames are captured
  (screencast or timed screenshots); frame rate and palette, within the
  size limit.
- How the temporary home makes paths display as `~/demo/…`.
- The exact wording of the README, in plain direct English, short
  sentences, no em dashes.
- Whether the stale statements found while checking are all fixed in
  place; anything that is a product bug becomes an issue.

## Done when

- The README on the branch has the sections above and every item of #22 is
  ticked or answered.
- `docs/images/demo.gif` exists, is under 3 MB, and was produced by the
  committed script.
- `npx vitest run`, `npm run build` and `node scripts/pack-check.mjs` pass.
- A fresh reviewer has read the branch.

## Results (2026-12-02)

- **Claude Code version.** The VM of #21 reports 2.1.334 (with tmux 3.4 and
  Node 18.19.1). Ben's machine has the same version. The README says
  "tested with Claude Code 2.1.334".
- **The sudo form passes.** `scripts/sudo-install-check.sh 20`: root installs
  the tarball with plain `npm install -g`; the user `node` finds the command
  on the default PATH, runs `install --dry-run`, `install`, the service,
  `doctor` (no FAIL) and `uninstall`. The unit points at the root-owned
  package and nothing in that package changes. The README names both forms.
- **The GIF.** `npm run demo` writes `docs/images/demo.gif`: 1200×720,
  19.8 s, 0.41 MB. The stand-ins report a folder under `/home/dev`, which
  does not exist, because the panel shows the full folder path and the real
  one is a temporary folder. The panel is closed with its × button: a click
  on the board only narrows it.
- **Found and fixed (product), on Ben's decision.** In the first minute a
  box read "Done just now ago" or "Finished just now ago". `timeAgo()` in
  `packages/web/src/format.ts` now leaves "ago" out after "just now", and
  the GIF was recorded again.
