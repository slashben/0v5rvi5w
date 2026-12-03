# Themes, and your own messages stand out (#42, #44)

## Intent

Two users' reports about reading the transcript. The green look is tiring
for some readers (#44), and in a long transcript your own messages are hard
to find because they differ from Claude's by text colour only (#42).

## Goals

- Three themes: **green** (today's look, the default), **dark** (plain,
  neutral text, no glow) and **light**.
- The browser remembers the chosen theme.
- In every theme your own messages are easy to find without relying on
  text colour.
- The green theme looks as it does today, except for your messages.

## Non-goals

- No custom colours, custom CSS file or font setting. #44 names them as an
  alternative; the answer on the issue is that themes come first.
- The theme does not follow the operating system's light or dark setting.
- The theme is not stored in the service's config or shared between
  browsers.
- The README demo GIF stays green.
- #41 and #43 (resizing) are separate.

## Anti-goals

- A theme in which something is unreadable: a workspace stripe, an alert,
  a diff row, highlighted code, a disabled button.
- A flash of the green theme on load when another theme is stored.
- A visible change to the green theme beyond your messages.

## Approaches

1. **One stylesheet, colours as variables, `data-theme` on `<html>`
   (chosen by Ben).** Each theme is one block of variables. Switching sets
   one attribute; no component knows about themes.
2. **One stylesheet per theme, loaded on demand.** A file load on each
   switch, a possible flash, and rules that drift apart between files.
3. **Theme in the service's config.** Needs a route and a config key; the
   issue asks for what "group by workspace" already does in the browser.

## Design

### Colours become variables

Every colour in `packages/web/src/theme.css` outside the theme blocks is a
`var(...)`. Today 36 lines hold a literal colour; after the change the only
literals are inside the three theme blocks. New variables cover at least:
transcript text, strong text, the heading glow, the tint of your messages,
links, the dialog backdrop, diff add and delete (background and text), and
the syntax highlight colours.

`:root` holds the green values, so a page with no `data-theme` or an
unknown one is green. `:root[data-theme="dark"]` and
`:root[data-theme="light"]` override them.

### The themes

- **green:** today's values, unchanged.
- **dark:** as in the mockup Ben approved: background `#161616`, panels
  `#1f1f1f`, text `#e8e8e8` / `#d6d6d6`, dim `#8c8c8c`, border `#3a3a3a`,
  no glow, today's alert amber, today's 16 workspace colours and syntax
  colours.
- **light:** as in the mockup: background `#ffffff`, panels `#f4f4f1`,
  text `#1a1a1a` / `#262626`, dim `#6a6a6a`, border `#cfcfca`, alert
  `#9a5200` on `#fff3d9`, darker syntax and diff colours, and its own 16
  workspace colours. Each light workspace colour keeps the hue of its
  green counterpart where it can, and has a contrast ratio of at least 3:1
  against both `#ffffff` and `#f4f4f1`.

The mockup values are the starting point; the builder may adjust a value
for contrast and says so in the pull request.

### Your messages (#42)

Style A from the mockup, in all themes: an item of kind `user` gets a left
border of 3px in the theme's main text colour, a light background tint
(`--user-bg`) and padding. The "YOU" label stays. Claude's messages, tool
lines, output and markers keep their look.

### Choosing and remembering

- A button in the top bar, next to "group by workspace" and shown on both
  tabs: label "theme", the button shows the current theme's name, a click
  steps green → dark → light → green.
- Stored under `0v5rvi5w.theme` in `localStorage`, read and written with
  the same try/catch as `0v5rvi5w.group`. A missing or unknown value means
  green.
- The stored theme is set on `<html>` before the first paint, by a small
  inline script in `index.html` (or the equivalent that Vite keeps inline),
  so no green frame is shown first.

## Tests

- The theme button steps through the three themes, sets `data-theme` on
  the document element and writes the storage key.
- A stored theme is applied on load; an unknown stored value gives green;
  storage that throws gives green and no error.
- A test reads `theme.css` and fails when a colour literal appears outside
  the three theme blocks, and when a theme block lacks a variable that
  `:root` defines for colour.
- A test computes the contrast of each light workspace colour against the
  two light backgrounds (3:1 or better).
- The existing suite stays green.

## Checked by a person

Each theme is looked at with the demo data (`npm run demo` serves it on a
spare port): the board with a blocked box, the panel with a long
transcript, a diff, highlighted code, the "New session" and "Resume…"
dialogs, the workspaces tab, and the file viewer. Ben's own service on
port 4777 is not touched.

## My calls (not decisions Ben made)

- The theme names shown are `green`, `dark`, `light`.
- A stepping button instead of a menu: three values, one click each.
- 3:1 as the contrast floor for workspace colours (they are stripes and
  short labels, not body text).
- One pull request closes #42 and #44.

## Left to the builder

- The variable names.
- Whether the light theme's diff and syntax colours need more than the
  mockup's values.
- How the pre-paint script is kept inline through the Vite build.

## Done when

- The three themes work as described and the choice survives a reload.
- `npx vitest run`, `npm run build` and `node scripts/pack-check.mjs` pass.
- A fresh reviewer has read the branch, and screenshots of the three
  themes are in the pull request.
