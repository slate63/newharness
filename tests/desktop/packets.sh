#!/bin/bash
# Linux: the app in a network of its own, whose only way out is one cable. Everything on that cable is recorded.
set -euo pipefail
name=$1; out=$PWD/test-results/packets-$name; mkdir -p "$out"
sudo ip netns add app; sudo ip link add outside type veth peer name inside netns app
sudo ip addr add 10.77.0.1/24 dev outside; sudo ip link set outside up
sudo ip netns exec app ip addr add 10.77.0.2/24 dev inside; sudo ip netns exec app ip link set inside up; sudo ip netns exec app ip link set lo up
sudo ip netns exec app ip route add default via 10.77.0.1
sudo mkdir -p /etc/netns/app; echo "nameserver 8.8.8.8" | sudo tee /etc/netns/app/resolv.conf
sudo sysctl -q net.ipv4.ip_forward=1; sudo iptables -t nat -A POSTROUTING -s 10.77.0.0/24 ! -o outside -j MASQUERADE; sudo iptables -I FORWARD -s 10.77.0.0/24 -j ACCEPT; sudo iptables -I FORWARD -d 10.77.0.0/24 -j ACCEPT
node tests/desktop/serve.ts "$out/servers.json" & server=$!
until [ -s "$out/servers.json" ]; do sleep 1; done
sudo tcpdump -i outside -n -U -w "$out/all.pcap" & sleep 2
sudo ip netns exec app sudo -u "$USER" env PATH="$PATH" HOME="$HOME" NH_HOST=10.77.0.1 NH_SERVERS="$out/servers.json" NH_MINUTES="$NH_MINUTES" NH_CONTROL="${NH_CONTROL:-}" bash -c 'date -u +%FT%T; curl -sS -m 10 -o /dev/null -w "the network inside works: %{http_code}\n" http://example.com/; xvfb-run -a pnpm exec playwright test -c tests/desktop/playwright.config.ts packets.spec.ts' || failed=1
sleep 1; sudo pkill tcpdump; kill $server
port=$(node -p "JSON.parse(require('fs').readFileSync('$out/servers.json')).port"); hostile=$(node -p "JSON.parse(require('fs').readFileSync('$out/servers.json')).hostile")
echo "servers $port $hostile"; echo "packets from the app in all:"; sudo tcpdump -n -r "$out/all.pcap" "src 10.77.0.2" 2>/dev/null | wc -l
echo "packets from the app that go anywhere but to the two servers:"
sudo tcpdump -n -tttt -r "$out/all.pcap" "ip and src 10.77.0.2 and not (dst 10.77.0.1 and tcp and (dst port $port or dst port $hostile))" 2>/dev/null > "$out/others.txt" || true
cut -c1-160 "$out/others.txt" | sed -n '1,30p'
echo 'by address:'; awk '{print $5, $6}' "$out/others.txt" | sort | uniq -c | sort -rn | sed -n '1,40p'
wc -l < "$out/others.txt"
exit "${failed:-0}"
