#!/bin/bash
# TEMPORARY. The published image as a server and, with the command of the dialog, as a runner, in the Linux system of a Windows machine.
set -euo pipefail
uname -a
if ! command -v docker >/dev/null; then apt-get update -q >/dev/null; apt-get install -qy docker.io >/dev/null; fi
docker info >/dev/null 2>&1 || { (dockerd >/tmp/dockerd.log 2>&1 &); for _ in $(seq 1 40); do docker info >/dev/null 2>&1 && break; sleep 1; done; }
docker info --format '{{.KernelVersion}} {{.SecurityOptions}}'
image=ghcr.io/slate63/newharness-server:edge
docker pull -q $image
docker run -d --name newharness -p 8080:8080 -v newharness_data:/data -v newharness_database:/database -v newharness_workspaces:/workspaces -e NH_DATABASE=internal $image >/dev/null
for _ in $(seq 1 90); do docker logs newharness 2>&1 | grep -q "Setup code" && curl -fs http://localhost:8080/api/session >/dev/null && break; sleep 1; done
code=$(docker logs newharness 2>&1 | grep -o "Setup code: [^ ]*" | tail -1 | cut -d" " -f3)
command=$(docker exec -i -e SETUP_CODE="$code" newharness node --input-type=module-typescript < p9.ts)
cd "$(mktemp -d)" && bash -c "$command"
for _ in $(seq 1 40); do docker logs newharness-runner 2>&1 | grep -q -e "The words of this runner" -e "cannot confine" && break; sleep 1; done
docker logs newharness-runner
docker logs newharness-runner 2>&1 | grep -q "The words of this runner"
echo "The runner joined here."
