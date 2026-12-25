# Third-party notices

NewHarness is licensed under Apache-2.0. It uses the work of others, each under its own licence. This list covers what is in the Docker image, and then what is used only for development.

Names and licences were read on 2026-12-21 from the installed packages, the system packages' copyright files and the labels of the images used. One was not in those places: the licence of uv was read from its project's repository, and a copy is in `licences/`.

The full licence texts of the JavaScript packages are in the image under `/app/node_modules`, those of the system packages under `/usr/share/doc`, that of Node.js in `/usr/share/doc/node/LICENSE`, and that of uv in `/usr/share/doc/newharness`.

## Programs in the image

These are separate programs that the server starts, or that commands may use.

| Component | Licence |
|---|---|
| PostgreSQL, with its client programs | PostgreSQL licence |
| Node.js | MIT, with parts under other licences listed in its own licence file |
| npm | Artistic-2.0 |
| uv | Apache-2.0 or MIT |
| bubblewrap | LGPL-2.0-or-later |
| git | GPL-2.0, with parts under other compatible licences |
| socat | GPL-2.0 with an OpenSSL exception |
| less | GPL-3.0-or-later or the Less licence (BSD-2-Clause) |
| tini | MIT |
| ripgrep | MIT or Unlicense |
| curl | curl licence (MIT style) |
| unzip, zip | Info-ZIP |
| Python | PSF-2.0 |
| pip | MIT, with bundled parts under other licences |

The image is built on Ubuntu 26.04. Its base packages, among them Bash (GPL-3.0-or-later), have their own licences. The source of the Ubuntu packages is available from Ubuntu.

## Libraries and fonts from Ubuntu

| Component | Licence |
|---|---|
| OpenSSL (libssl) | Apache-2.0 |
| libnss-wrapper | BSD-3-Clause |
| ICU, Kerberos, LDAP, SASL, libxml2, libxslt, readline and other libraries PostgreSQL uses | Their own licences, under `/usr/share/doc` |
| libstdc++ and other GCC runtime libraries | GPL-3.0 with the GCC Runtime Library Exception |
| fontconfig | HPND style |
| DejaVu fonts | Bitstream Vera licence; the changes are in the public domain |
| CA certificates | MPL-2.0 for the list, GPL-2.0-or-later for the scripts |

## Python packages for the document skills

| Component | Licence |
|---|---|
| python-docx, openpyxl, python-pptx | MIT |
| pypdf, ReportLab, lxml, pandas, contourpy, cycler, kiwisolver | BSD-3-Clause |
| NumPy | BSD-3-Clause, with parts under other permissive licences |
| matplotlib | Matplotlib licence (based on PSF) |
| fontTools, pytz, six | MIT |
| python-dateutil, packaging | Apache-2.0 or BSD |
| pyparsing | MIT |
| XlsxWriter | BSD-2-Clause |
| Pillow | MIT-CMU |
| typing-extensions | PSF-2.0 |

## Server

| Component | Licence |
|---|---|
| pg and its parts (pg-connection-string, pg-pool, pg-protocol, pg-types, pgpass, postgres-array, postgres-bytea, postgres-date, postgres-interval, xtend) | MIT |
| pg-int8, split2 | ISC |
| @electric-sql/pglite | Apache-2.0; the PostgreSQL inside it has the PostgreSQL licence |
| @modelcontextprotocol/client, @modelcontextprotocol/core, @modelcontextprotocol/server | Apache-2.0 |
| @cfworker/json-schema | MIT |
| diff | BSD-3-Clause |
| docx, fflate, ignore, marked, node-diff3, robots-parser, undici, ws, yazl, zod | MIT |
| buffer-crc32 (used by yazl) | MIT |
| fast-xml-parser, with @nodable/entities, anynum, fast-xml-builder, is-unsafe, path-expression-matcher, strnum, xml-naming | MIT |
| nanoid (used by docx), parse5, parse5-htmlparser2-tree-adapter (inside docx) | MIT |
| parse5-html-rewriting-stream, with parse5 and parse5-sax-parser | MIT |
| pdfjs-dist | Apache-2.0; see below for its parts |
| yaml | ISC |
| @napi-rs/canvas (used by pdfjs-dist) | MIT |
| @opentelemetry/api (an interface the MCP client and server depend on; NewHarness sends no telemetry) | Apache-2.0 |
| cross-spawn, eventsource, eventsource-parser, jose, path-key, pkce-challenge, shebang-command, shebang-regex | MIT |
| isexe, which | ISC |
| @mozilla/readability, cssomnom (used by linkedom) | Apache-2.0 |
| linkedom, boolbase, uhyphen | ISC |
| turndown, @joplin/turndown-plugin-gfm, dom-serializer, html-escaper, htmlparser2 | MIT |
| @mixmark-io/domino (used by turndown) | BSD-2-Clause and MIT |
| nodemailer | MIT-0 |
| imapflow, tsdav | MIT |
| @zone-eu/mailsplit (used by imapflow) | MIT or EUPL-1.1 and later; used here under MIT |
| encoding-japanese, iconv-lite, ip-address, libbase64, libmime, libqp, safer-buffer, smart-buffer, socks (used by imapflow) | MIT |
| pino and its parts (@pinojs/redact, atomic-sleep, on-exit-leak-free, pino-abstract-transport, pino-std-serializers, process-warning, quick-format-unescaped, real-require, safe-stable-stringify, sonic-boom, thread-stream; used by imapflow, whose log is switched off) | MIT |
| debug, ms, xml-js (used by tsdav) | MIT |
| node-ical | Apache-2.0 |
| The table of time zone names inside node-ical, made from the Unicode CLDR | Unicode-3.0 |
| rrule-temporal, temporal-polyfill, temporal-utils (used by node-ical) | MIT |
| temporal-spec (used by rrule-temporal and temporal-polyfill) | Apache-2.0 |
| sax (used by xml-js) | BlueOak-1.0.0 |
| css-select, css-what, domelementtype, domhandler, domutils, entities, nth-check | BSD-2-Clause |

Parts inside pdfjs-dist:

| Part | Licence |
|---|---|
| OpenJPEG | BSD-2-Clause |
| PDFium's JBIG2 decoder, Foxit fonts | BSD-3-Clause |
| QCMS, QuickJS | MIT |
| Adobe character maps | BSD-3-Clause |
| Liberation fonts | GPL-2.0 with a font exception |
| Colour profile | CC0-1.0 |

## Interface

| Component | Licence |
|---|---|
| react, react-dom, scheduler | MIT |
| marked | MIT |
| DOMPurify | MPL-2.0 or Apache-2.0; used under Apache-2.0 |
| KaTeX | MIT |
| KaTeX fonts | OFL-1.1 |
| highlight.js | BSD-3-Clause |
| CodeMirror 6 (its `@codemirror/` packages), with its `@lezer/` parsers, @marijn/find-cluster-break, crelt, style-mod, w3c-keyname | MIT |
| uqr | MIT |
| @xterm/xterm, @xterm/addon-fit | MIT |
| mermaid and its `@mermaid-js` packages | MIT |
| Chart.js, @kurkle/color | MIT |
| D3 and its `d3-` packages, delaunator, internmap | ISC |
| d3-ease, rw | BSD-3-Clause |
| robust-predicates | Unlicense |
| commander, iconv-lite, safer-buffer, @types/trusted-types | MIT |

## Built-in shell

What interprets commands on a machine whose kernel cannot confine programs. Versions and hashes are in `packages/engine/fetch-runtime.ts` and `packages/engine/wheels.json`. The licence texts of Deno, Pyodide, just-bash and isomorphic-git are in the image under `/usr/share/doc/newharness`, those of the Python packages inside their wheels under `/usr/local/lib/newharness/engine/wheels`.

| Component | Licence |
|---|---|
| Deno | MIT |
| Pyodide, unchanged; [its source](https://github.com/pyodide/pyodide/tree/314.0.8) | MPL-2.0 |
| CPython, inside Pyodide | PSF-2.0 |
| just-bash, with re2js (MIT), ieee754 (BSD-3-Clause) and other packages in its bundle | Apache-2.0 |
| isomorphic-git, async-lock, diff3, ignore, minimist, minimisted, pify | MIT |
| pako, inside isomorphic-git | MIT and Zlib |
| clean-git-ref, crc-32, inside isomorphic-git | Apache-2.0 |
| diff, sprintf-js | BSD-3-Clause |
| zod | MIT |
| numpy | BSD-3-Clause, with parts under 0BSD, MIT, Zlib and CC0-1.0 |
| pandas, contourpy, cycler, kiwisolver, lxml, pypdf, ReportLab | BSD-3-Clause |
| matplotlib | Matplotlib licence (based on PSF) |
| fonttools, openpyxl, et_xmlfile, python-docx, python-pptx, pyparsing, pytz, six, charset-normalizer | MIT |
| Pillow | MIT-CMU |
| packaging | Apache-2.0 or BSD-2-Clause |
| python-dateutil | Apache-2.0 and BSD-3-Clause |
| typing-extensions | PSF-2.0 |
| XlsxWriter | BSD-2-Clause |

## Files based on other work

| File | Based on | Licence |
|---|---|---|
| `apps/server/security/seccomp.json` | Docker's default seccomp profile (moby) | Apache-2.0 |
| `packages/protocol/src/key-words.ts` | The English word list of [BIP 39](https://github.com/bitcoin/bips/blob/master/bip-0039.mediawiki) by Marek Palatinus, Pavol Rusnak, Aaron Voisine and Sean Bowe; the licence was read there on 2026-12-25 | MIT |

## In the test image `engine-proof`

`tests/proofs/engine` builds a separate image that shows whether commands could be interpreted safely on a machine. It is the server's image with these added. Their versions and hashes are in `tests/proofs/engine/Dockerfile` and `wheels.json`. The licence texts of Deno, Pyodide and just-bash are in that image under `/usr/share/doc/engine-proof`, those of the Python packages inside their wheels under `/proof/wheels`. Names and licences were read on 2026-12-22 from the projects' repositories, the npm registry and the packages.

| Component | Licence |
|---|---|
| Deno | MIT |
| Pyodide, unchanged; [its source](https://github.com/pyodide/pyodide/tree/314.0.8) | MPL-2.0 |
| CPython, inside Pyodide | PSF-2.0 |
| just-bash, with re2js (MIT), ieee754 (BSD-3-Clause) and other packages in its bundle | Apache-2.0 |
| numpy | BSD-3-Clause, with parts under 0BSD, MIT, Zlib and CC0-1.0 |
| pandas, contourpy, cycler, kiwisolver, lxml, pypdf, ReportLab | BSD-3-Clause |
| matplotlib | Matplotlib licence (based on PSF) |
| fonttools, openpyxl, et_xmlfile, python-docx, python-pptx, pyparsing, pytz, six, charset-normalizer | MIT |
| Pillow | MIT-CMU |
| packaging | Apache-2.0 or BSD-2-Clause |
| python-dateutil | Apache-2.0 and BSD-3-Clause |
| typing-extensions | PSF-2.0 |
| XlsxWriter | BSD-2-Clause |

## Used with the sample reverse proxy

`compose.proxy.yaml` starts a separate image that Docker downloads from its publisher. It is not part of the NewHarness image.

| Component | Licence |
|---|---|
| Caddy | Apache-2.0 |

## Development only

These are not in the image.

| Component | Licence |
|---|---|
| @modelcontextprotocol/node | Apache-2.0 |
| @modelcontextprotocol/sdk | MIT |
| @modelcontextprotocol/server-everything | Apache-2.0 and MIT; the project is moving from MIT to Apache-2.0 |
| @playwright/test, typescript | Apache-2.0 |
| express, oxlint, vite, @vitejs/plugin-react, vitest | MIT |
| @types/express, @types/node, @types/react, @types/react-dom, @types/ws | MIT |
| tcpdump (test image and the recipe in `docs/privacy.md`) | BSD-3-Clause |

## Desktop app

`apps/desktop` is not in the image, and nothing of this section is fetched for a server. The app runs on Electron, which is fetched for its development and would be part of a packed app.

| Component | Licence |
|---|---|
| Electron | MIT |
| Chromium, in Electron | BSD-3-Clause, with parts under other licences listed in the `LICENSES.chromium.html` that comes with Electron |
| Node.js, in Electron | MIT, with parts under other licences listed in its own licence file |
| FFmpeg, in Electron | LGPL-2.1-or-later |
| @electron/get, @electron-internal/extract-zip, env-paths, progress (fetch Electron) | MIT |
| graceful-fs (fetches Electron) | BlueOak-1.0.0 |
| semver (fetches Electron) | ISC |
| sumchecker (fetches Electron) | Apache-2.0 |

## Models

Models are not part of NewHarness. You get them through your model program, and each has a licence of its own.
