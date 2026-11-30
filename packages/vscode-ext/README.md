# 0v5rvi5w

Companion extension for the local 0v5rvi5w dashboard. It connects every VS Code window to the service on `127.0.0.1` (setting `0v5rvi5w.port`, default 4777), reports the window's terminals, and focuses a terminal when the dashboard asks. It contributes no commands or UI.

The "active terminal" it reports is the window's last-active terminal even when the terminal panel is hidden (VS Code exposes no panel visibility), so the dashboard's two-second "seen" rule can fire while that terminal is not actually on screen.
