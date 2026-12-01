# Workspaces tab with a file browser (issue #6)

## Intent

The dashboard shows sessions, but the work happens in folders. When Claude mentions a file in the chat,
looking at it means leaving the dashboard. The dashboard gets a second tab, "Workspaces", that shows each
folder with a running session: its sessions, its git state, and a read-only file browser. The main use:
click a file name in a session's chat and land in the Workspaces tab with that file open, then go back.

## Goals

- Two tabs in the header: "Sessions" (the board, the default) and "Workspaces".
- A workspace is a folder that has at least one running session. Each shows its sessions with their states,
  the git branch and changed files (when it is a git repo), and a lazily loaded file tree.
- A file opens read-only: syntax highlighted, Markdown rendered, and for a changed file the diff against `HEAD`.
- File references in the chat are links: file tool lines, and file paths Claude writes in its text.
  A click opens the file in the Workspaces tab, at the line when one was given.
- Smooth navigation: switching tabs loses nothing (the open panel and its scroll position stay), the browser's
  Back button returns from a file to the chat, and a reload of the Workspaces tab keeps the open file.
- Ignored files (`.gitignore`) are hidden in the tree by default, with a toggle to show everything.

## Non-goals

- Remembering workspaces after their last session ends (Ben's decision). The workspace leaves the tab.
- Editing, creating, renaming or deleting files. Staging, committing or any other git write.
- Telling which session changed which file. Changed files are the folder's, from `git status`.
- Image, PDF or other binary previews. A binary file shows "Binary file, not shown".
- Searching file names or contents.
- Diffs against anything but `HEAD` (no staged-only view, no branch comparison, no history).
- Linking paths in running prose, in fenced code blocks, in user messages or in tool output.
- Live updating of an open file. It is re-read when opened and on "Refresh".

## Anti-goals

- A file outside the known workspace folders readable through the service, by `..`, an absolute path or a symlink.
- File contents readable by another web page (a page on another origin calling the loopback service).
- File contents or a diff inserted into the page as HTML.
- A link in the chat that leads nowhere (text that only looked like a path).
- Running git in a way that lets a repository's own configuration start a program.
- A large repository or a large file freezing the page or the service (whole-tree walks, megabytes highlighted).

## What was checked

- The web app (`packages/web`, Preact) is one `Board` component with a side `Panel`; there is no routing and
  the open session (`openKey`) is component state. Workspace frames exist only while "group by workspace" is on;
  the panel always shows `view.cwd`.
- The session list arrives over SSE as `SessionView[]`, each with `key`, `cwd`, `folder`, `name`, `state`.
  The set of workspaces can be derived in the browser from it.
- The service (`packages/service/src/http.ts`) refuses non-local `Host`/`Origin` on every route (`allowed`).
  Control routes also require same origin, `X-0v5rvi5w: 1` and a JSON content type (`controlAllowed`).
  It serves no file contents and runs no git today.
- `Markdown.tsx` lexes with `marked` and builds elements; nothing is inserted as HTML. `safeHref` allows
  only `http`, `https` and `mailto`, so a Markdown link to a file is shown as its raw text today. Images are not loaded.
- Tool lines (`ToolLine` in `Panel.tsx`) are one button, `▸ Name: summary`; the tool's `input` (with
  `file_path` for Read, Edit and Write, `notebook_path` for NotebookEdit) is on the item.
- `Panel.tsx` marks a finished turn seen whenever the page is visible and focused while the panel is open.
- A session's `cwd` is taken as is from Claude Code's session file (`store.ts`). Whether Claude Code updates
  it when a session changes folder was not checked.
- How Claude Code does it: it does not search text for file names. Claude is told to write references as
  `file_path:line_number`, and Markdown links or `file://` addresses are emitted as terminal hyperlinks. Its
  web version disables links that point outside the session's folder and says why. (From its changelog and
  from the instructions of the session that wrote this; whether anything checks that the file exists is not known.)
- In this project's transcripts, Claude's text held 45 file references in backticks, no Markdown links to
  files and no bare paths in prose. So backtick spans are where the references are.
- `git` 2.49 is installed. `lowlight` 3.3.0 (highlight.js grammars, returns a tree instead of HTML) is on npm.

## Approaches (which chat text becomes a link)

1. **The service confirms candidates (chosen by Ben).** The browser collects candidates from a message and asks
   the service which are files in the session's workspace. Always current (a file created a second ago
   links), no dead links, bare names can be resolved. Costs a request per message and a short delay.
2. **The browser holds the workspace's file list** and matches locally. Instant, but the list is stale exactly
   for freshly created files, and large for a big repository. Rejected.
3. **Link anything path-like, check on click.** Cheapest, but produces dead links. Rejected.

Taken from Claude Code after Ben asked how it does this: candidates are the forms Claude is told to write
(backtick spans, Markdown links), not prose; links outside the workspace are shown disabled with a reason.

Ben also chose: tabs (Sessions default, Workspaces) rather than a separate page or a wider side panel; only
running-session workspaces; links from tool lines and from Claude's text.

Calls I made (Ben did not object when they were listed): git through the `git` binary; `lowlight` for
highlighting; our own diff component, no diff library.

## Design

### Tabs and URLs

```
0v5rvi5w   [Sessions] [Workspaces]                       [New session] group by workspace [on]
```

- The location hash is the source of truth for the tab and for what is open in Workspaces:
  `#/` (Sessions), `#/workspaces`, `#/workspaces?root=<cwd>&path=<relative path>&line=<n>&view=diff`,
  and `#/workspaces?root=<cwd>&dir=<relative path>` for a folder (the tree expanded to it, no file open).
- The Workspaces tab button goes to the last Workspaces location of this page visit (so the file that was open
  is open again), or to `#/workspaces` the first time. Tab clicks push a history entry. (My call.)
- While the Sessions tab is hidden, an open panel does not mark its session seen; it does when the tab is
  shown again. (My call: a turn that finished behind the Workspaces tab was not seen.)
- Both tabs stay mounted; the inactive one is hidden. So the board, the open panel, its scroll position
  and its unsent prompt text survive a visit to Workspaces, and the tree's expanded folders survive a visit to Sessions.
- Opening a file from the chat or from the tree pushes a history entry; Back returns to where the click was.
  Selecting files one after another in the tree replaces the entry instead (my call: Back should leave the
  file browser in one step, not replay every file looked at).
- The open session panel is not put in the URL (as today: a reload of Sessions closes the panel).
- "group by workspace" is shown only on the Sessions tab. The document title rule (waiting count) is unchanged.
- The Workspaces code (tree, viewer, highlighter) is loaded on first use, so the board's load does not grow.

### The Workspaces tab

```
▾ 0v5rvi5w  ⎇ main          │ packages/web/src/Board.tsx     [File|Diff] [Refresh]
  ● working  fix-quit        │ ──────────────────────────────────────────────────
  ○ idle     review          │  40   const toggle = () => {
  Changed (3)                │  41     const next = !group;
   M packages/web/src/Board.tsx   42     setGroup(next);
   ? notes.md                │
  Files          [show all]  │
   ▸ docs                    │
   ▾ packages                │
     ▸ core                  │
▸ other-repo  ⎇ dev          │
```

- Left: one collapsible section per workspace, ordered by folder name; the label is the folder name with the
  full path as its title, as on the board's frames. Workspaces are the distinct `cwd` values of the current
  sessions. Two sessions in different folders of one repository (or in two worktrees) are two workspaces.
- **Sessions:** name and state of each session in the folder. A click goes to the Sessions tab with that
  session's panel open.
- **Changed:** from `git status`, limited to the workspace folder, paths relative to it, with the status letter
  (modified, added, deleted, renamed, untracked). A click opens the file in Diff view. Refreshed every 5 seconds
  while the Workspaces tab is visible and the section is expanded, and on "Refresh". More than 500 entries:
  the first 500 and a line saying how many more.
- **Files:** the tree. A folder's entries are fetched when it is expanded, and again on "Refresh". Folders
  first, then files, by name. "show all" also lists ignored entries, dimmed. `.git` is never listed.
  A folder with more than 2000 entries shows the first 2000 and a line saying so.
- A folder that is not a git repository has no branch and no Changed list, and its tree hides nothing.
- A workspace is whatever folder the session file names now. If a session's folder changes, its old workspace
  goes away (unless another session is in it) and the new one appears. (My call.)
- When a workspace's last session ends, its section goes away; if its file was open, the right side says
  "This workspace has no running session any more." (The service would refuse further reads anyway.)
- Entry points besides the tab itself: the frame label on the board (when grouped) and the folder path in the
  session panel both open the Workspaces tab with that workspace expanded and scrolled into view.
- Right: the viewer. Empty state: "Choose a file."

### The viewer

- Header: the path relative to the workspace, a File/Diff switch (only for a changed file in a repo), and for
  a Markdown file a Rendered/Source switch (Rendered first; Source when the file was opened with a line). "Refresh" re-reads.
- **File:** line numbers and highlighting by file extension. A requested line is scrolled to the middle and
  marked; a range marks all its lines. Text is built as elements from the highlighter's tree.
- **Limits:** a file over 1 MB is not sent ("File is too large to show (n MB)"). A file over 200 KB or 5000
  lines is shown without highlighting. A file with a NUL byte in its first 8 KB is binary and not shown.
  Text is decoded as UTF-8 (invalid bytes become the replacement character).
- **Markdown, rendered:** the existing `Markdown` component (so no raw HTML and no images). A relative link
  in it is resolved in the browser against the file's own folder and opens that path in the viewer without
  asking the service first (a missing target shows "File not found"). A link that climbs out of the workspace
  is shown disabled; a `#anchor` link is plain text. (My call.)
- **Diff:** git's unified diff of the working file against `HEAD`, drawn by our own component: hunk headers,
  added and removed lines coloured, old and new line numbers. Not highlighted by language. An untracked file
  has no diff: the switch is absent and it opens as a file. A deleted file opens as Diff only.
  A diff over 1 MB is cut with a line saying so. A repository with no commit yet: Changed lists files, no Diff.
- A file opened from the chat or the tree opens in File view; from the Changed list, in Diff view.
- When a file is opened, the tree expands to it and scrolls it into view. A file that the tree hides
  (ignored) still opens; the tree is left as is.
- Errors are shown in the viewer in place of the content: "File not found", "Not a file", "Could not read the file".

### Links in the chat

**Tool lines.** For Read, Edit, Write and NotebookEdit (`notebook_path`; a notebook opens as its JSON text), the tool line gets a link next to its summary showing
the file name (the line itself stays the expand button). Inside the session's folder → opens the file.
Outside → shown disabled with the title "Outside this session's workspace". No service call is needed: the
path is absolute and compared with `view.cwd` in the browser; the service checks again on read.

**Claude's text** (assistant messages only). Candidates are:

- a backtick span that looks like a path: no whitespace, at most 300 characters, not a URL, and it contains
  a `/` or ends in `.<extension>`; optionally followed by `:line`, `:line:column`, `:line-line` or `#Lline`;
- a Markdown link whose target is not `http`, `https` or `mailto` (a relative path, an absolute path, or `file://`).

The panel sends a message's candidates to the service and renders the confirmed ones as links (a backtick
span keeps its code look). Until the answer arrives, and for everything not confirmed, the text looks as it
does today. Results are remembered per session in the browser; a candidate that was not confirmed is asked
again when the panel is reopened (the file may exist by then).

Resolution in the service, for the session's folder as root:

1. Absolute path (or `file://`): inside the root and existing → a link. Not inside the root → "outside",
   answered without touching the disk; shown disabled with the same title as above.
2. Relative path containing `/`: tried relative to the root. If it does not exist: linked when exactly one
   file in the workspace's file list ends with it (Claude often writes `src/Board.tsx` for `packages/web/src/Board.tsx`).
3. Bare name (`Board.tsx`): linked when exactly one file in the file list has that name.
4. A folder resolves too; its link expands the tree to it.
5. Anything else: not a link.

The file list is `git ls-files` (tracked plus untracked-but-not-ignored), cached per workspace for a few
seconds. In a folder that is not a git repository only rules 1, 2 (exact) and 4 apply.

### Service routes

All are refused for non-local hosts as today. All additionally require the `X-0v5rvi5w: 1` header, which a
page on another origin cannot send without a preflight the service never grants; responses are JSON with
`X-Content-Type-Options: nosniff`. (File contents are never served raw, so a workspace file cannot be loaded
as a script or a page from the service's origin.)

- `GET /api/workspaces/git?root=` → `{ repo: false }` or `{ repo: true, branch?: string, detached?: string, changed: { path, status }[], more: number }`.
- `GET /api/workspaces/tree?root=&dir=&all=0|1` → `{ entries: { name, type: 'dir' | 'file', ignored?: true }[], more: number }`.
- `GET /api/workspaces/file?root=&path=` → `{ kind: 'text', text, size }`, `{ kind: 'binary', size }`, `{ kind: 'too-large', size }` or `{ kind: 'error', reason }`.
- `GET /api/workspaces/diff?root=&path=` → `{ diff: string, truncated: boolean }` or `{ kind: 'error', reason }`.
- `POST /api/sessions/:key/resolve` with `{ candidates: string[] }` (at most 50, each at most 500 characters) →
  `{ results: ({ kind: 'file' | 'dir', path, line?, endLine? } | { kind: 'outside' } | null)[] }`, in the same order.

### Path rules (in the service, for every route)

- `root` must be exactly the `cwd` of a session the store currently has. Otherwise 404.
- `path`/`dir` are relative to the root, with no NUL. The target's real path (symlinks resolved) must be the
  root's real path or inside it; otherwise the answer is the same as for a missing file. A symlink inside the
  tree that points outside is listed but cannot be opened or expanded.
- Nothing under a `.git` directory is listed or read (my call: it can hold credentials in remote addresses).
- Ignored files are readable when asked for by path (the "show all" toggle and chat links reach them). That
  includes files such as `.env`. Accepted: the reader is the dashboard's own page on loopback, on the machine
  that holds the file. Ben's decision: keep it open (no deny-list).

### Git

- Run with argument lists, never through a shell, with a timeout (5 seconds) and an output cap.
- Read-only commands only: `status --porcelain`, `rev-parse`/`symbolic-ref` for the branch, `diff HEAD -- <path>`,
  `ls-files`, `check-ignore`.
- Hardened so a repository's configuration cannot start a program or write: no optional locks,
  `core.fsmonitor` off, `diff` with `--no-ext-diff --no-textconv`, no pager, no prompts
  (`GIT_TERMINAL_PROMPT=0`). Paths are passed after `--`.
- git missing or failing: the workspace is treated as not a repository (tree and files still work).
- Request paths are passed with `--literal-pathspecs`, so a path can never be read as pathspec magic (`:/`, `:(top)…`, globs).
- Known limit (accepted after the final review): a clean/process filter that the repository's own `.git/config`
  defines (`filter.<name>.clean`) still runs when git compares modified files. git has no switch to turn filters
  off. `.git/config` does not come with a clone, so this needs someone who can already write to the local
  repository, where every git command run by the user or by a session is exposed the same way.

### Security notes

- New exposure: file contents of workspace folders over the loopback port. Bounded by the path rules, the
  header requirement and the size caps above.
- The resolve route answers "outside" for any absolute path not under the root without looking at the disk,
  so it cannot be used to probe for files elsewhere.
- File names, paths, branch names and file contents are rendered as text only.

## Tests

- Path rules: `..`, absolute `path`, a symlink leading outside, a symlink inside, `.git`, an unknown root, a
  root that is a prefix of a known one, NUL.
- Tree: folders first; ignored entries hidden, and present and marked with `all=1`; `.git` absent; the cap.
- File: text, binary, too large, missing, a directory.
- Git (against a temporary repository): branch, detached head, no commits, each status letter, a session in a
  subfolder (paths relative to it), a non-repository, git failing; diff of a modified file; the hardening flags
  are on the command line.
- Resolve: each rule above, the line forms, an ambiguous bare name, outside without a disk access, the limits.
- HTTP: every new route refuses a request without the header and a non-local host; unknown session key.
- Web: hash ↔ tab; both tabs stay mounted (panel survives a round trip); candidates extracted from backtick
  spans and Markdown links and not from prose or code blocks; confirmed candidates become links, others stay
  as they are; outside links disabled; tool-line link; a click sets the hash; the viewer scrolls to and marks
  the line; File/Diff and Rendered/Source switches; the limits' messages; diff rendering from a unified diff;
  a workspace disappearing while its file is open.

## Delivery

Built on a branch (`workspace-view`). Ben tests it by hand from the branch before it is merged to `main`.

## To verify by hand

- Click a `file:line` reference in a real chat, read the file, press Back: same panel, same scroll position.
- A repository with a large `node_modules`: the tree stays quick, and "show all" does too.
- A long file and a long diff scroll smoothly.
- The Changed list follows a session that is editing files.

## Left to the builder

- Module layout in the service (for example `workspace.ts` for paths, tree and files, `git.ts` for git, runners injected).
- Component split in the web package, and the styling within the existing theme.
- Which highlight.js grammars are bundled (the "common" set is the default) and the extension-to-language map.
- How the browser batches and remembers resolve requests.
- How ignored entries are found for a folder listing (`check-ignore` on the entries, or `ls-files`).
