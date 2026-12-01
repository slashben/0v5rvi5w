# Show the session's model (issue #3)

## Intent

Sessions in the same workspace can run different models, and today the only way to tell which is to go
to the terminal. The dashboard should show each session's current model on its box and in the side panel.

## Goals

- The side panel header shows the model's display name, for example `Opus 5.5`.
- Each box on the board shows the model family (`opus`, `fable`) on its bottom line, right-aligned.
- The value follows a `/model` switch: it is correct after the next turn ends.
- The board and the panel read the same value from the tracked session state.

## Non-goals

- Showing the models of subagents. Only the main session's model is shown.
- Switching the model from the dashboard (that is `/model` through the prompt box).
- Detecting a `[1m]` context variant by any means other than the model ID. If the ID carries the
  suffix it is shown; if it does not, nothing is inferred.

## Anti-goals

- A guessed model. When no source has a value, nothing is shown.
- A label that competes with the alert on a blocked box, or that pushes status text out of the box.

## What was checked

- Registry (`<config dir>/sessions/<pid>.json`): no model field.
- Hook payloads: `SessionStart` carries `model` (full ID) only some of the time. In recorded events it
  was missing on a `resume` and on 3 of 7 `startup` events. No other event carries the main session's
  model; `model` inside `tool_input` is an `Agent` call's argument, not the session's model.
- Transcript: every assistant entry has `message.model` with the full ID. Subagent turns are in
  separate files, so the main file holds only the main session's model. Entries written for API errors
  carry `<synthetic>`.

## Approaches

1. **Transcript only.** Correct after every turn, but empty until the first reply.
2. **`SessionStart` hook only.** Available before the first reply, but often missing, and stale after `/model`.
3. **Both, latest observation wins (chosen).** The hook fills the gap before the first reply; the
   transcript corrects it at each turn end. It costs one transcript tail read per session per turn end,
   which the existing mtime cache already makes cheap.

Ben approved approach 3, the box layout below, and the family name on the box with the full name in the panel.

## Design

### Source and state

- `Tracked` gains `model?: string`, holding the raw model ID.
- A `SessionStart` hook whose payload has a non-empty string `model` sets it (`HookPayload` gains `model?: string`).
- The assistant `PanelItem` gains `model?: string`, filled from `message.model` when the transcript is
  parsed. `<synthetic>` and non-string values are dropped.
- The store reads the model from the last assistant item that has one in the transcript tail:
  - when a session is first added, and
  - when a turn ends (`Stop` hook), and when the registry reports the session idle for sessions without hooks.
  It feeds the value to the reducer as a new event, `{ t: 'model'; at: number; model: string }`.
- Latest observation wins. An observation without a value never clears an existing one.
- `SessionView` gains `model?: string` (raw ID). Formatting is done in the web package.

### Display names (`packages/web/src/format.ts`)

- `modelName(id)`: `claude-<family>-<major>[-<minor>]` becomes `<Family> <major>[.<minor>]`, for example
  `claude-opus-5-5` gives `Opus 5.5` and `claude-fable-5` gives `Fable 5`. Version parts are one or two
  digits, so a trailing date such as `-20250101` is ignored. A `[1m]` suffix on the ID is kept:
  `Sonnet 5.5 [1m]`. Anything that does not match is returned unchanged (the raw ID).
- `modelFamily(id)`: the lower-case family (`opus`) when the ID matches, otherwise the raw ID.

### Panel

The model's display name is shown in the header's meta row, next to the state, dim. Its `title` is the raw ID.
Nothing is rendered when there is no model.

### Box

The family name sits on the bottom line, right-aligned, dim, normal weight (also on blocked boxes, where
the line is bold and red). Its `title` is the display name. Status text wraps around it: upper rows keep
the full width and only the last row gives up the label's space.

```
my-session                ◌ ↗
0v5rvi5w
Editing packages/web/src/
Panel.tsx · 2m          fable
```

```
other-session               ↗
some-folder
Finished 14m ago         opus
```

A raw ID that did not map to a family is clipped with an ellipsis at about half the box width.

## Tests

- Transcript parsing: model captured on assistant items; `<synthetic>` dropped.
- Reducer: `SessionStart` with and without `model`; a `model` event overrides; a missing value does not clear.
- Store: model set at add and refreshed on `Stop`; a view without any source has no `model`.
- `modelName` / `modelFamily`: the IDs seen in real transcripts (`claude-opus-5-5`, `claude-fable-5-2`,
  `claude-fable-5`, `claude-opus-4-8`, `claude-haiku-5-5`), a dated ID, a `[1m]` ID, an unknown ID.
- Box and Panel: label rendered with a model, absent without one.

## Left to the builder

- The CSS that pins the label to the last row of the wrapping line (a right float placed after the text
  is the expected way).
- Whether the store reads the tail directly or through the existing `itemsOf` cache.
