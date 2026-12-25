#!/bin/bash
# macOS: the system says which program each packet belongs to.
set -euo pipefail
out=$PWD/test-results/packets-mac; mkdir -p "$out"
node tests/desktop/serve.ts "$out/servers.json" & server=$!
until [ -s "$out/servers.json" ]; do sleep 1; done
sudo tcpdump -i pktap,all -n -U -w "$out/all.pcap" & sleep 2
NH_HOST=$(ipconfig getifaddr en0) NH_SERVERS="$out/servers.json" pnpm exec playwright test -c tests/desktop/playwright.config.ts packets.spec.ts || failed=1
sleep 1; sudo pkill tcpdump; kill $server
cat "$out/servers.json"; echo; echo "where packets of Electron go, with their number:"
sudo tcpdump -n -k NPD -r "$out/all.pcap" 2>/dev/null | grep -i "electron" > "$out/electron.txt" || true
wc -l < "$out/electron.txt"; head -5 "$out/electron.txt"
grep -oE "IP6? [^ ]+ > [^ ]+:" "$out/electron.txt" | awk '{print $4}' | sort | uniq -c | sort -rn | head -60
echo "names looked up by the system while it ran (any program):"; sudo tcpdump -n -k NP -r "$out/all.pcap" "udp port 53" 2>/dev/null | grep -oE "(A|AAAA|HTTPS)\? [^ ]+" | sort | uniq -c | sort -rn | head -40
exit "${failed:-0}"
