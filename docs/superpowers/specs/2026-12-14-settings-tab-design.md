# A Settings tab

Date: 2026-12-14. Size: a small project, service and web packages.

## Intent

The dashboard has no place for settings. Two live in the top bar (theme, group by workspace) and three live in
`~/.config/0v5rvi5w/config.json`, which only a text editor can change. Ben wants one Settings screen that holds
all of them. It is also where the optional Nemotron voice engine will later be added and chosen; that is a
separate design and nothing about voice is built here.

## Goals

- A third tab, Settings, next to Sessions and Workspaces, at `#/settings`.
- Theme and "group by workspace" move from the top bar to the Settings tab.
- The three config file settings (`defaultWorkspace`, `configDirs`, `port`) can be edited there and are saved to
  `config.json` by the service.
- A saved change applies at once where it can. Where it cannot, the screen says to run `0v5rvi5w install`, and
  says so only while that is true.

## Non-goals

- Voice settings, the Nemotron engine, any WebSocket from the page.
- Restarting the service or running install from the dashboard.
- Moving theme and group into `config.json`. They stay in the browser's storage, under the same keys.
- Settings for things that are not settings today.

## Anti-goals

- A save must never damage `config.json`: no half-written file, no loss of entries the service does not know, no
  overwrite of a file the service could not parse.
- The screen must never say a change is applied when it is not.
- A page on another origin must not be able to read or change the settings.

## Approaches

How a saved change takes effect:

1. **Save, then tell the user to run install for port and config folders.** Smallest; nothing applies live
   except the default workspace.
2. **Apply live what can be applied; ask for a reinstall for the rest (chosen by Ben).** Needs the service's
   parts to read the current configuration and not a copy taken at startup.
3. **The service runs the install steps itself.** A web request would edit Claude's settings files and restart
   the service that answers it. Too much risk for the convenience.

## Behaviour

### The tab

```
[ Sessions ] [ Workspaces ] [ Settings ]                    [ New session ]

Appearance                                (kept in this browser)
  Theme               ( green | dark | light )
  Group by workspace  [ on ]

Service                                   (saved to config.json)
  Default workspace   [ ~/projects         ]
  Config folders      [ ~/.claude          ] [x]
                      [ ~/work/.claude     ] [x]  hooks missing: run `0v5rvi5w install`
                      [ add ]
  Port                [ 4780 ]  running on 4777: run `0v5rvi5w install` to apply
                                                                    [ Save ]
```

- The top bar loses the theme button and the group switch. Everything else in it stays.
- Appearance changes apply as they are clicked. Theme is a three-way choice, where the old button stepped
  through the themes. Storage keys and the before-first-paint script in `index.html` do not change.
- Service changes are sent with one Save button. Save is disabled while nothing has changed.
- Folders are shown with `~` for the home folder, and `config.json` keeps the `~` form when the user typed it.

### What each setting does on save

| Setting | Live effect | Needs `0v5rvi5w install` |
|---|---|---|
| Default workspace | The New session form uses it the next time it opens. Empty clears the setting. | No |
| Config folder added | Scanned from the next refresh: its sessions and its history appear. | Yes, to add the hooks to that folder's `settings.json` |
| Config folder removed | Dropped from the scan, the history and the New session form. | No. Its hooks stay in that folder; the screen does not mention them |
| Port | None. The service keeps its port until it restarts. | Yes: install rewrites the hook scripts and restarts the service |

### The "run install" notes

They come from the checks `0v5rvi5w doctor` already has, run by the service against the saved configuration:

- per config folder, `checkHooks`: a note on the folder's row when its hooks are missing or out of date;
- for the port: a note when the saved port differs from the port the service is listening on, or when
  `checkHookScripts` fails for the saved port.

The notes are read again each time the tab is opened and after each save, so they clear once install has run.

### Validation, by the service

A save is refused as a whole, with the reason shown next to the field, when:

- the port is not an integer from 1 to 65535;
- a config folder or the default workspace is not an existing folder;
- the list of config folders is empty or has the same folder twice;
- `config.json` exists and is not a JSON object. The message says to repair the file by hand.

Whether a new port is free is not checked; install already reports a busy port.

Changed after the branch review (2026-12-14):

- Only a folder that the save adds must exist. A folder already in the saved list (a default that was never
  created, or one deleted since) does not block a save.
- Two entries that reach the same folder through a symbolic link or another spelling count as listed twice.
- A `config.json` that is a symbolic link is written at its target, and the file keeps its mode.
- When the file differs from what the service is using (a hand edit), the tab shows
  `changed in the file: restart the service to apply` at the folder list or the default workspace.

### Writing the file

The service reads `config.json` again, replaces the three entries, keeps every other entry, and writes the file
atomically (temporary file, then rename), creating the folder when it is missing.

### Access

- `GET /api/settings`: the saved values, the port the service is listening on, and the notes. Requires the
  `x-0v5rvi5w: 1` header, like file contents.
- `POST /api/settings`: guarded by `controlAllowed`, like every other route that changes something.

## Decided how

- The service holds one current configuration. The registry scan, the launcher and the history read it when
  they work, so a save changes what they see. `stateDir` and the listening port never change while running.
- `Route` gains `{ tab: 'settings' }`.

## Left to the builder

- Names and file layout, the shape of the JSON bodies, how the form looks in the three themes.
- Whether the history needs a cache reset when the folders change.

## Known limits

- Removing a config folder leaves its hooks in that folder's `settings.json`, so they keep calling the service.
  The plan must check what the service does with a hook event from a folder it no longer lists.
- Sessions in a newly added folder show with less detail until install has added the hooks.
