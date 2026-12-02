#!/usr/bin/env bash
# Turns the bare Ubuntu server box into what a desktop user would have before meeting 0v5rvi5w:
# GNOME, tmux, Node and npm from Ubuntu's own archive, VS Code, Claude Code. Runs as root, and can
# be run again. It installs nothing that 0v5rvi5w's own output is supposed to lead the user to
# (no Window Calls extension, no Extension Manager) and nothing of 0v5rvi5w itself.
#
# Installing the desktop upgrades systemd, which takes the VM's network down until a restart, and with
# it the ssh connection Vagrant runs this over. A package install killed halfway leaves the VM
# unusable, so the work runs detached from the connection. The first `vagrant up` therefore ends with
# "The SSH connection was unexpectedly closed". Give the install ten minutes, then run
# `vagrant reload --provision`: it restarts the VM and finishes the steps that need the network.
set -euo pipefail

log=/var/log/desktop-provision.log
done_marker=/var/lib/desktop-provision.done
work=/usr/local/sbin/desktop-provision-work

if [ "${1:-}" != work ]; then
  if [ ! -e "$done_marker" ] && ! pgrep -f "$work work" >/dev/null; then
    install -m 755 "$0" "$work"
    setsid nohup "$work" work > "$log" 2>&1 < /dev/null &
  fi
  while [ ! -e "$done_marker" ]; do
    pgrep -f "$work work" >/dev/null || { tail -30 "$log"; echo "provisioning stopped before it finished; see $log" >&2; exit 1; }
    sleep 10
  done
  tail -1 "$log"
  exit 0
fi

export DEBIAN_FRONTEND=noninteractive
dpkg --configure -a   # finishes an install that an earlier run left halfway
apt-get update -qq
apt-get install -y -qq ubuntu-desktop-minimal tmux curl git nodejs npm
getent hosts api.snapcraft.io >/dev/null || { echo "the desktop is installed but the network is down: run \`vagrant reload --provision\`" >&2; exit 1; }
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

touch "$done_marker"
echo "provisioned: $(. /etc/os-release && echo "$PRETTY_NAME"), $(tmux -V), node $(node --version)"
