#!/usr/bin/env bash
# Turns the bare Ubuntu server box into what a desktop user would have before meeting 0v5rvi5w:
# GNOME, tmux, Node and npm from Ubuntu's own archive, VS Code, Claude Code. Runs as root, and can
# be run again. It installs nothing that 0v5rvi5w's own output is supposed to lead the user to
# (no Window Calls extension, no Extension Manager) and nothing of 0v5rvi5w itself.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

apt-get update -qq
apt-get install -y -qq ubuntu-desktop-minimal tmux curl git nodejs npm
snap install code --classic

# Log the vagrant user straight into the desktop. Wayland stays GDM's own choice.
install -d /etc/gdm3
cat > /etc/gdm3/custom.conf <<'GDM'
[daemon]
AutomaticLoginEnable=true
AutomaticLogin=vagrant
GDM
systemctl set-default graphical.target

# A user-level npm prefix, so `npm install -g` needs no sudo. Ubuntu's ~/.profile puts ~/.local/bin
# on the PATH at login when the folder exists.
sudo -iu vagrant bash -c 'npm config set prefix ~/.local && mkdir -p ~/.local/bin'

# Claude Code, the way its install page says (the native installer). Signing in is done by hand.
sudo -iu vagrant bash -c 'command -v claude >/dev/null || curl -fsSL https://claude.ai/install.sh | bash'

echo "provisioned: $(. /etc/os-release && echo "$PRETTY_NAME"), $(tmux -V), node $(node --version)"
