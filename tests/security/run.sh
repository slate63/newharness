#!/bin/sh
# Builds the server image and runs the security suite inside it, with exactly the grants the Compose file gives.
# NH_SERVER_IMAGE_BUILT=1: the image newharness-server is there already (GitHub builds it with a layer cache).
set -eu
cd "$(dirname "$0")/../.."
if [ "${NH_SERVER_IMAGE_BUILT:-}" != 1 ]; then docker build -q -f apps/server/Dockerfile -t newharness-server . >/dev/null; fi
docker build -q -f tests/security/Dockerfile -t newharness-security . >/dev/null
apparmor=""
if docker info --format '{{.SecurityOptions}}' | grep -q apparmor; then apparmor="--security-opt apparmor=newharness"; fi
# shellcheck disable=SC2086
exec docker run --rm --cap-drop ALL --security-opt no-new-privileges \
  --security-opt seccomp=apps/server/security/seccomp.json $apparmor newharness-security "$@"
