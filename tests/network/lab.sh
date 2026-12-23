#!/usr/bin/env bash
# Runs a command inside a simulated internet. It requires neither root nor a real network:
#
#   home a ── router ra ──┐
#                         inet (STUN and TURN)
#   home b ── router rb ──┘
#
# The routers translate addresses like home routers and drop unsolicited packets.
# tests/network/*.spec.js changes the delay, packet loss, routers and links during a test.
set -e
if [ -z "$LAB" ]; then exec env LAB=1 unshare -Urnm --propagation private --kill-child --fork --pid --mount-proc "$0" "$@"; fi
here=$(dirname "$(realpath "$0")")
mount -t tmpfs lab /run
mkdir -p /run/netns /run/lab
echo nameserver 100.64.0.1 > /run/lab/resolv.conf
resolv=$(realpath -m /etc/resolv.conf)
mkdir -p "$(dirname "$resolv")"; [ -e "$resolv" ] || touch "$resolv"
mount --bind /run/lab/resolv.conf "$resolv"
ip link set lo up
for n in a b ra rb inet; do ip netns add $n; ip -n $n link set lo up; done
i=0
for h in a b; do
  i=$((i + 1))
  ip link add lan netns $h type veth peer name lan netns r$h
  ip link add wan netns r$h type veth peer name w$h netns inet
  ip -n $h addr add 192.168.$i.2/24 dev lan
  ip -n r$h addr add 192.168.$i.1/24 dev lan
  ip -n r$h addr add 100.64.$i.2/24 dev wan
  ip -n inet addr add 100.64.$i.1/24 dev w$h
  ip -n $h link set lan up; ip -n r$h link set lan up; ip -n r$h link set wan up; ip -n inet link set w$h up
  ip -n $h route add default via 192.168.$i.1
  ip -n r$h route add default via 100.64.$i.1
  ip netns exec r$h sysctl -qw net.ipv4.ip_forward=1
  ip netns exec r$h nft -f - <<RULES
table ip nat { chain out { type nat hook postrouting priority 100; oifname wan masquerade; }; }
table ip filter { chain pass { type filter hook forward priority 0; iifname wan ct state new drop; };
  chain own { type filter hook input priority 0; iifname wan ct state new drop; }; }
RULES
  printf '#!/bin/sh\nexec ip netns exec %s "%s" "$@"\n' $h "${CHROMIUM:?Run this inside nix develop}" > /run/lab/browser-$h
  chmod +x /run/lab/browser-$h
done
ip -n inet addr add 100.64.0.1/32 dev lo
ip netns exec inet sysctl -qw net.ipv4.ip_forward=1
ip netns exec inet node "$here/stun.js" &
# There is no public route. The test server's database and logs also remain in the lab.
command -v turnserver >/dev/null || { echo 'Run this inside nix develop' >&2; exit 1; }
ip netns exec inet turnserver -n --listening-ip=100.64.0.1 --relay-ip=100.64.0.1 \
  --realm=coplay.test --lt-cred-mech --user=lab:only-in-this-lab --no-cli --no-tls --no-dtls \
  --pidfile=/run/lab/turn.pid --userdb=/run/lab/turn.db --log-file=stdout >/run/lab/turn.log 2>&1 &
PATH="$here/../../node_modules/.bin:$PATH" "$@"
