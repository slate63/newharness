# syntax=docker/dockerfile:1
# The server's image with a program that shows whether commands could be interpreted safely on a machine. See proof.ts.
#
#   docker build -t engine-proof tests/proofs/engine && docker run --rm engine-proof
#
# Every download has its hash here or in wheels.json, and the build stops when one differs. For x86-64.
ARG SERVER=ghcr.io/slate63/newharness-server:edge

FROM ubuntu:26.04@sha256:a8417def3fc37c2d8cf513fe69ef871d415a45a27847779fae461c5047710edd AS parts
RUN apt-get update && apt-get install -y --no-install-recommends bzip2 ca-certificates gcc libc6-dev python3 unzip
WORKDIR /load
ADD --checksum=sha256:8ce63c0f2940d01c56d01c24669876398f2308ace98791f0648e882e09cb2b63 https://github.com/denoland/deno/releases/download/v2.9.10/deno-x86_64-unknown-linux-gnu.zip deno.zip
ADD --checksum=sha256:ff3e5f9d9bc8e98ff30b99515535fc24d375994f47a978c61975d653e162ca37 https://github.com/pyodide/pyodide/releases/download/314.0.8/pyodide-core-314.0.8.tar.bz2 pyodide.tar.bz2
ADD --checksum=sha256:9b01f95474bcafa4a2a5e35c1841551490235fc546419cc0308624615d5a44cb https://registry.npmjs.org/just-bash/-/just-bash-3.6.5.tgz just-bash.tgz
ADD --checksum=sha256:f62497fffecc0852960c8d3e6934b9db86d16396e9b604072e923892cae3a588 https://raw.githubusercontent.com/denoland/deno/v2.9.10/LICENSE.md licences/deno.txt
ADD --checksum=sha256:1f256ecad192880510e84ad60474eab7589218784b9a50bc7ceee34c2b91f1d5 https://raw.githubusercontent.com/pyodide/pyodide/314.0.8/LICENSE licences/pyodide.txt
COPY wheels.json engine-start.c ./
RUN python3 - <<'PYTHON'
import hashlib, json, os, urllib.request
os.makedirs("/made/proof/wheels")
for name, wheel in json.load(open("wheels.json")).items():
    data = urllib.request.urlopen(wheel["url"], timeout=120).read()
    if hashlib.sha256(data).hexdigest() != wheel["sha256"]: raise SystemExit(f"{name} is not the file it should be")
    open("/made/proof/wheels/" + wheel["url"].rsplit("/", 1)[1], "wb").write(data)
PYTHON
# Pyodide's files stay as they are. The shell's file names three packages that are not beside it; `ls`, the only command that is timed, needs none.
RUN mkdir -p /made/bin /made/proof/engine/just-bash \
  && unzip -q deno.zip -d /made/bin && chmod 755 /made/bin/deno \
  && tar -xjf pyodide.tar.bz2 -C /made/proof/engine \
  && tar -xzf just-bash.tgz && cp package/LICENSE licences/just-bash.txt \
  && sed -E 's#from"(diff|sprintf-js|turndown)"#from"./nothing.js"#g' package/dist/bundle/browser.js > /made/proof/engine/just-bash/browser.js \
  && ! grep -qE 'from"(diff|sprintf-js|turndown)"' /made/proof/engine/just-bash/browser.js \
  && echo 'export const sprintf = undefined; export default undefined;' > /made/proof/engine/just-bash/nothing.js \
  && echo '{"type":"module"}' | tee /made/proof/package.json > /made/proof/engine/package.json \
  && printf 'Pyodide 314.0.8 is under the Mozilla Public License 2.0 and is not changed here.\nIts source: https://github.com/pyodide/pyodide/tree/314.0.8\n' > licences/pyodide-source.txt \
  && gcc -O2 -Wall -Wextra -Werror -o /made/engine-start engine-start.c \
  && chmod -R a+rX /made licences

FROM ${SERVER}
LABEL org.opencontainers.image.title="engine-proof" org.opencontainers.image.description="Shows whether commands could be interpreted safely on this machine. It is not the server."
COPY --from=parts /made/bin/deno /usr/local/bin/deno
COPY --from=parts /made/engine-start /usr/local/lib/newharness/engine-start
COPY --from=parts /made/proof /proof
COPY --from=parts /load/licences /usr/share/doc/engine-proof
COPY proof.ts verdict.ts attempts.ts wire.ts wheels.json /proof/
COPY inside.ts wire.ts /proof/engine/
RUN mkdir /disk && chown 10001:10001 /disk
VOLUME /disk
WORKDIR /proof
HEALTHCHECK NONE
ENTRYPOINT ["tini", "--", "setpriv", "--reuid=10001", "--regid=10001", "--clear-groups", "--no-new-privs", "node", "/proof/proof.ts"]
