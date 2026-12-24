#!/bin/bash
# Runs the `docker run` commands of README.md as they are written, with the image newharness-server, on a Linux host whose kernel is made to
# offer less, step by step. Needs sudo, jq and port 8080. It turns off user namespaces on the host.
set -euo pipefail
cd "$(dirname "$0")/../.."

# The command under a heading, with any extra options, on the local image
command_under() {
  python3 - "$1" "${2:-}" <<'X'
import re, sys
text = open("README.md").read().split(f"\n{sys.argv[1]}\n", 1)[1]
command = re.search(r"```bash\n(docker run.*?)```", text, re.S).group(1)
command = command.replace("ghcr.io/slate63/newharness-server:edge", "newharness-server").replace("/volume1/docker/newharness", "/tmp/nas")
print(command.replace("docker run -d", f"docker run -d {sys.argv[2]}", 1))
X
}
# The optional line for a folder of one's own under "On a NAS", with a folder of this machine
folder_line() {
  python3 - <<'X'
import re
text = open("README.md").read().split("\n### On a NAS\n", 1)[1].split("\n### ", 1)[0]
print(re.search(r"```bash\n +(-v /volume1/papers:/offered/papers) \\\n```", text).group(1).replace("/volume1/", "/tmp/"))
X
}
answers() { for _ in $(seq 1 60); do curl -fs http://localhost:8080/api/session >/dev/null && return; sleep 1; done; docker logs newharness; return 1; }
logged() { [[ "$(docker logs newharness 2>&1)" == *"$1"* ]] || { echo "The log does not say: $1"; docker logs newharness; exit 1; }; }
# No process in the container is root or has a capability, and those that hold the data cannot use the network
is_confined() {
  local process
  for process in $(docker top newharness -eo pid | tail -n +2); do
    sudo grep -q "^CapEff:\s*0000000000000000$" "/proc/$process/status" || { echo "process $process has rights"; exit 1; }
    sudo grep -qP "^Uid:\t$1\t$1\t$1\t$1$" "/proc/$process/status" || { echo "process $process is another user"; exit 1; }
  done
}
# Nothing in the container can open the memory, the environment or the files of a part of the server
cannot_be_read() {
  docker exec -i -u "$1" newharness sh <<'X'
sleep 60 & own=$!
cat /proc/$own/environ > /dev/null || { echo "This check sees nothing at all"; exit 1; }
seen=0
for process in /proc/[0-9]*; do
  case ${process#/proc/} in $$|$own) continue ;; esac
  name=$(tr '\0' ' ' < $process/cmdline 2>/dev/null) || continue
  for part in environ mem; do if (exec 3< $process/$part) 2>/dev/null; then echo "$part of a process can be opened: $name"; exit 1; fi; done
  if ls $process/fd > /dev/null 2>&1; then echo "the files of a process can be opened: $name"; exit 1; fi
  case $name in *core-main.ts*|*nethelper*|*"postgres -D"*) seen=$((seen + 1)) ;; esac
done
kill $own
[ $seen -ge 3 ] || { echo "Only $seen of the server's three parts were found"; exit 1; }
X
}
gone() { docker stop newharness >/dev/null; test "$(docker inspect -f '{{.State.ExitCode}}' newharness)" = 0; docker rm -v newharness >/dev/null; }

sudo sysctl -qw user.max_user_namespaces=0
echo "== no user namespaces"
# Docker's own health check would show up among the processes, so it is off here.
command_under '## Start it with `docker run`' --no-healthcheck | bash
answers
logged "Database: ready"
logged "Setup code"
logged "kept off the network by a system call filter"
is_confined 10001
cannot_be_read 10001:10001
gone

echo "== no system call filters either, as on some NAS systems"
jq '.syscalls |= map(if .action == "SCMP_ACT_ALLOW" then .names -= ["prctl", "seccomp"] else . end)
  | .syscalls += [{"names": ["prctl"], "action": "SCMP_ACT_ERRNO", "errnoRet": 22, "args": [{"index": 0, "value": 22, "op": "SCMP_CMP_EQ"}]},
    {"names": ["prctl"], "action": "SCMP_ACT_ALLOW", "args": [{"index": 0, "value": 22, "op": "SCMP_CMP_NE"}]}]' apps/server/security/seccomp.json > /tmp/old-kernel.json
old="--security-opt seccomp=/tmp/old-kernel.json"
mkdir -p /tmp/nas/data /tmp/nas/database /tmp/nas/models /tmp/nas/workspaces
echo weights | sudo tee /tmp/nas/models/mine.gguf >/dev/null
sudo chown -R 1026:100 /tmp/nas
command_under '### On a NAS' "$old --no-healthcheck" | bash
answers
logged "Database: ready"
logged "Setup code"
logged "cannot keep the part that holds your data off the network"
# From another machine: at this one's own address, without https, but not under a public name
address=$(hostname -I | cut -d" " -f1)
curl -fs "http://$address:8080/api/session" >/dev/null
test "$(curl -s -o /dev/null -w '%{http_code}' -H 'Host: evil.example' "http://$address:8080/")" = 421
is_confined 1026
cannot_be_read 1026:100
gone

echo "== the same with --cap-add SYS_ADMIN"
command_under '### On a NAS' "$old --no-healthcheck --cap-add SYS_ADMIN" | bash
answers
docker logs newharness
logged "Database: ready"
logged "Setup code"
if [[ "$(docker logs newharness 2>&1)" == *"cannot keep the part"* ]]; then echo "It says the data part has a network"; exit 1; fi
is_confined 1026
cannot_be_read 1026:100
for name in core-main.ts "postgres -D"; do
  process=$(pgrep -of "$name")
  test -z "$(sudo nsenter -t "$process" -n ip -o link show up)" || { echo "$name has a network"; exit 1; }
  if sudo nsenter -t "$process" -n curl -sm4 -o /dev/null https://1.1.1.1; then echo "$name can reach out"; exit 1; fi
done
sudo nsenter -t "$(pgrep -of nethelper/src/main.ts)" -n curl -sm10 -o /dev/null https://1.1.1.1
docker exec newharness getent hosts host.docker.internal
docker restart -t 30 newharness >/dev/null
answers
gone
command_under '### On a NAS' "$old" | bash
for _ in $(seq 1 40); do test "$(docker inspect -f '{{.State.Health.Status}}' newharness)" = healthy && break; sleep 1; done
test "$(docker inspect -f '{{.State.Health.Status}}' newharness)" = healthy
gone

echo "== with folders of the machine"
# The least that is needed: the server's user may open and change the folder, and read the files.
mkdir -p /tmp/papers /tmp/nas2/data /tmp/nas2/database /tmp/nas2/workspaces
echo "Dear Bob" > /tmp/papers/letter.md
chmod 400 /tmp/papers/letter.md
chmod 700 /tmp/papers
sudo chown -R 1026:100 /tmp/papers /tmp/nas2
line=$(folder_line)
command_under '### On a NAS' "$old $line -v /tmp/papers:/offered/old:ro -v /tmp/nas2/data:/offered/data -v /tmp/nas2:/offered/all -v /tmp/not-there:/offered/nowhere" | sed 's#/tmp/nas/#/tmp/nas2/#' | bash
answers
# As the guide says to find out which user the server is
test "$(docker exec newharness grep -E '^(Uid|Gid)' /proc/1/status | awk '{print $2}' | xargs)" = "1026 100"
code=$(docker logs newharness 2>&1 | grep -o "Setup code: [^ ]*" | tail -1 | cut -d" " -f3)
before=$(docker logs newharness 2>&1 | wc -l)
docker exec -i -e SETUP_CODE="$code" newharness node --input-type=module-typescript < tests/container/offered-folders.ts
if docker logs newharness 2>&1 | tail -n "+$((before + 1))" | grep -i error; then echo "The log shows an error"; exit 1; fi
gone
test "$(sudo ls -A /tmp/papers)" = letter.md
test "$(sudo stat -c %u:%g:%a /tmp/papers/letter.md)" = 1026:100:400

echo "== the core alone, as Compose runs it, on the same kernel, with a models folder and settings that mean nothing to it"
docker run -d --name newharness $old --network none --user 1026:100 --cap-drop ALL --security-opt no-new-privileges:true -e NH_ROLE=core -e NH_MODELS_DIR=/models -e NH_LLAMA_SERVER=/opt/llama/llama-server -v /tmp/nas/data:/data -v /tmp/nas/database:/database -v /tmp/nas/models:/models -v /tmp/nas/workspaces:/workspaces newharness-server
for _ in $(seq 1 60); do [[ "$(docker logs newharness 2>&1)" == *"Database: ready"* ]] && break; sleep 1; done
logged "Database: ready"
gone
test "$(sudo cat /tmp/nas/models/mine.gguf)" = weights
echo "All of it works."
