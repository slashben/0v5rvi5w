# By-hand install check in a clean desktop VM

The VM is an Ubuntu 24.04 desktop that has never seen this repo. Only the tarball goes in.

**The rule:** after the VM is provisioned, follow only what 0v5rvi5w itself prints (the `install`
output, the `doctor` fixes, the page). Any step that needs knowledge from outside is a finding:
write it down, it goes into the README.

## Bring it up (on the host, in this folder)

| Step | Expect |
|---|---|
| `npm run pack` at the repo root | `0v5rvi5w-<version>.tgz` at the repo root |
| `vagrant up` | downloads the box the first time, then ends with "The SSH connection was unexpectedly closed": installing the desktop takes the VM's network down. The install carries on inside the VM |
| wait ten minutes, then `vagrant reload --provision` | ends with a `provisioned:` line |
| `vagrant reload` | the VM window shows the GNOME desktop, logged in as `vagrant` |
| `vagrant upload ../../0v5rvi5w-<version>.tgz /home/vagrant/` | the tarball is in the VM's home folder |

## Scripted, over `vagrant ssh`

For `systemctl --user` and `gnome-extensions` over ssh, first:
`export XDG_RUNTIME_DIR=/run/user/$(id -u) DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u)/bus`

| # | Step | Expect |
|---|---|---|
| S1 | `loginctl show-session $(loginctl list-sessions --no-legend \| awk '$3=="vagrant" && $4!="" {print $1; exit}') -p Type`, `tmux -V`, `node --version`, `gnome-shell --version` | `Type=wayland`; tmux 3.2 or newer; Node 18 or newer. If the type is `x11`, the jump steps below do not prove the Wayland path |
| S2 | `npm install -g ~/0v5rvi5w-<version>.tgz`, then `0v5rvi5w install`, then `0v5rvi5w doctor` | each exits; `systemctl --user is-active 0v5rvi5w` prints `active`; keep all output |
| | *the by-hand steps H1 to H5 happen here* | |
| S3 | on the host `vagrant reload`, then in the VM `systemctl --user is-active 0v5rvi5w` and `curl -sf -o /dev/null http://127.0.0.1:4777/ && echo up` | `active` and `up`, with nobody having started the service |
| | *by hand after the restart: "New session" on the page still opens a terminal running Claude* | |
| S4 | `0v5rvi5w uninstall`, then `npm uninstall -g 0v5rvi5w` | the last line of `uninstall` names the state folder it keeps |
| S5 | `ls ~/.config/systemd/user/0v5rvi5w.service`; `systemctl --user is-active 0v5rvi5w`; `code --list-extensions`; `find ~ -iname '*0v5rvi5w*' -not -path '*/.npm/*'` | no unit; not `active`; no `0v5rvi5w` extension; only `~/.local/share/0v5rvi5w` (two no-op stubs), `settings.json.0v5rvi5w-bak` where a settings file existed before the install, `~/.local/state/0v5rvi5w`, the uploaded tarball, and the extension's folder under `~/.vscode/extensions` until VS Code is next started |
| | *the by-hand step H6 happens here* | |

## By hand, in the VM window

| # | Step | Expect |
|---|---|---|
| H1 | Open a terminal, run `claude`, sign in | Claude Code starts a session; leave it with `/exit` |
| H2 | Run `0v5rvi5w doctor`. Do what each `Fix:` says, and run it again, until there is no `FAIL` and no `warn` for tmux, gnome-terminal, code, claude or Window Calls | every fix can be followed as written; the Window Calls command prints `('successful',)` after Install is chosen in GNOME's dialog |
| H3 | Open `http://localhost:4777` in the browser | the dashboard page, empty or with the session from H1 |
| H4 | Terminal session: start one from the page ("New session"). Ask Claude to create a file. Answer the permission request on the page. Send a prompt from the page's prompt box. Switch to another window, then click the session's jump | the session appears on the page; the request shows there and the answer reaches Claude; the prompt arrives in the terminal; the jump brings the terminal window to the front |
| H5 | VS Code session: open a folder in VS Code, run `claude` in its terminal, ask for something that needs permission, answer on the page, then switch away and click jump | the session appears; the answer reaches Claude; the jump brings VS Code to the front on that terminal |
| H6 | After S4 and S5, with a Claude session from before the uninstall still open: give it one more prompt that uses a tool | it works, with no hook error shown |

For each step note: passed, or what happened instead.

## Afterwards

`vagrant destroy` removes the VM together with the Claude sign-in inside it.
