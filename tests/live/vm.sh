#!/usr/bin/env bash
# vm.sh shot NAME | move X Y | click X Y
# X and Y are fractions of the screen between 0 and 1. The virtual machine is the one that was
# specified for "npm run live -- setup".
set -e
here=$(dirname "$(realpath "$0")")
domain=$(node -p 'JSON.parse(fs.readFileSync(process.argv[1])).domain' "$here/../../.local/live-vm/config.json")
V=(virsh -c qemu:///system)
ev(){ "${V[@]}" qemu-monitor-command "$domain" "{\"execute\":\"input-send-event\",\"arguments\":{\"events\":[$1]}}" >/dev/null; }
axis(){ node -p 'Math.round(process.argv[1] * 32767)' "$1"; }
mv_(){ ev "{\"type\":\"abs\",\"data\":{\"axis\":\"x\",\"value\":$(axis "$1")}},{\"type\":\"abs\",\"data\":{\"axis\":\"y\",\"value\":$(axis "$2")}}"; }
btn(){ ev "{\"type\":\"btn\",\"data\":{\"button\":\"left\",\"down\":$1}}"; }
case $1 in
 shot) "${V[@]}" screenshot "$domain" "$here/$2.png" >/dev/null;;
 move) mv_ "$2" "$3";;
 click) mv_ "$2" "$(node -p 'process.argv[1] - .003' "$3")"; sleep .15; mv_ "$2" "$3"; sleep .15; btn true; sleep .08; btn false;;
esac
