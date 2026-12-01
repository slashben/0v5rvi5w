# Remote Control link on the session box (issue #8)

Status: approved
Date: 2026-12-01

## Intent

Some sessions are connected with Claude Code Remote Control (`/remote-control`), so they can also be
driven from claude.ai or the mobile app. Today the dashboard does not show which ones, and opening
the remote session means finding its link in the terminal. Show it on the box, one click away.

## Goals

- A session with Remote Control on shows a small link icon on its box that opens the session on
  claude.ai in a new tab.
- The side panel header shows the same link.

## Non-goals and anti-goals

- No "disconnected" state: no icon when Remote Control is off or the value is missing.
- Never claim a live connection the data cannot back up (see below).
- Nothing is sent from the dashboard; the link goes to the user's own claude.ai account.
- The icon's click must not select the box or open the panel.

## What the registry says (checked against Claude Code 2.1.333)

- `<config dir>/sessions/<pid>.json` carries `bridgeSessionId: "session_…"` while Remote Control is
  on. Claude Code writes it when the bridge handle is set and writes `null` when the handle is torn
  down, so turning Remote Control off clears it promptly (the service rescans the registry).
- Claude Code builds the URL as `https://claude.ai/code/<compat session id>`; the registry already
  holds the compat `session_…` form.
- A temporary network drop is not recorded: the handle stays and Claude Code's "live" flag is
  in-memory only. So the field means "Remote Control is on", not "connected right now". The
  tooltip says so.
- Sessions from different config dirs (e.g. `~/.claude` and `~/.claude-personal`) may belong to
  different claude.ai accounts; the link works only if the browser is signed in to the right one.
  Not detectable; accepted.
- The registry is an internal format; a missing or unexpected field means no icon.

## Approaches

1. **Registry entry to view field (chosen).** `scanRegistry` reads `bridgeSessionId`, the store's
   `view()` turns it into `remoteUrl` on `SessionView`, next to `name`, which is read from the
   registry entry the same way. Board and panel read the one field.
2. **Through the `Tracked` reducer** (`Tracked.registry`), as the issue suggested. That state exists
   to derive working/blocked; carrying a link through the reducer adds an event field and plumbing
   for no behavioral gain. Rejected.
3. **Ask Claude Code for live connection status.** No interface exposes it. Rejected.

## Design

- **core / service:** `RegistryEntry.bridgeSessionId?: string`, set only when the value matches
  `^session_[A-Za-z0-9]+$` (anything else, including `null`, is absent; keeps the URL safe).
  `SessionView.remoteUrl?: string` = `https://claude.ai/code/<id>`, omitted when absent. Changes are
  picked up by the existing registry rescan; the view must update when the field appears or goes.
- **web, box:** when `remoteUrl` is set, a `☁` anchor in `box-top` before the `↗` jump button:
  `target="_blank" rel="noopener noreferrer"`, `aria-label` and `title`
  "Remote Control on, open on claude.ai (may be reconnecting)". Its click stops propagation so the
  box is not selected.
- **web, panel header:** the same link as text, "Open on claude.ai", same tooltip.
- **Tests:** registry parsing (valid, absent, `null`, malformed); store view carries / omits
  `remoteUrl` and updates when it changes; box shows the link only when set and clicking it does not
  select; panel header shows it only when set.

## Left to the builder

- Exact styling of the icon and header link (follow the existing `.jump` / header styles, dim
  until hover).
- Where the header link sits among the existing header controls.
