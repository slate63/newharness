#!/bin/sh
# Builds the server image and runs the security suite inside it, with exactly the grants the Compose file gives.
set -eu
cd "$(dirname "$0")/../.."
# NH_BUILT: both images are there already. NH_REPORT: where the report of the tests goes, as JSON.
if [ -z "${NH_BUILT:-}" ]; then
  docker build -q -f apps/server/Dockerfile -t newharness-server . >/dev/null
  docker build -q -f tests/security/Dockerfile -t newharness-security . >/dev/null
fi
apparmor=""
if docker info --format '{{.SecurityOptions}}' | grep -q apparmor; then apparmor="--security-opt apparmor=newharness"; fi
if [ -n "${NH_REPORT:-}" ]; then set -- "$@" --reporter=default --reporter=json --outputFile.json=/tmp/report.json; fi
container="newharness-security-$$"
result=0
# shellcheck disable=SC2086
docker run --name "$container" --cap-drop ALL --security-opt no-new-privileges \
  --security-opt seccomp=apps/server/security/seccomp.json $apparmor newharness-security "$@" || result=$?
# Fetched afterwards, so that the container is given no folder of this machine.
if [ -n "${NH_REPORT:-}" ]; then docker cp -q "$container:/tmp/report.json" "$NH_REPORT" || true; fi
docker rm -fv "$container" >/dev/null
exit "$result"
