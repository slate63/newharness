/** Import rules the spec depends on. Run by `pnpm lint`. */
import { globSync, readFileSync } from "node:fs";

type Rule = { files: string; except?: RegExp; forbid: RegExp; why: string };
const rules: Rule[] = [
  // viewer/preview.ts is the exception: it runs inside the preview's frame and may reach only the preview's own address.
  { files: "apps/web/src/**/*.{ts,tsx}", except: /protocol-client\.ts$|\/worker\/|\/viewer\/preview\.ts$/, forbid: /\b(fetch|WebSocket|XMLHttpRequest|EventSource|sendBeacon)\s*\(/, why: "the interface reaches a core only through the protocol client" },
  // The service worker stands between the page and the server, so it has to ask for the app's own files itself.
  { files: "apps/web/src/worker/*.ts", except: /\.test\.ts$/, forbid: /\b(WebSocket|XMLHttpRequest|EventSource|sendBeacon|importScripts)\s*\(|\bimport\(|https?:\/\//, why: "the service worker asks only for the app's own files, which are the same for everybody" },
  { files: "apps/web/src/**/*.{ts,tsx}", forbid: /from "(@newharness\/(?!protocol|documents)|node:)/, why: "the interface imports only the protocol and documents packages" },
  { files: "{apps/web,packages/documents}/src/**/*.{ts,tsx}", forbid: /"@newharness\/protocol\/holder/, why: "what the server says to other computers never reaches the interface" },
  { files: "packages/protocol/src/{index,entities,methods,method,api}.ts", forbid: /"\.\/(holder|holder-channel|holder-terminal|key-words)\.ts"/, why: "what the server says to other computers has exports of its own, so that it never reaches the interface" },
  { files: "packages/protocol/src/**/*.ts", except: /\.test\.ts$|\/holder-channel\.ts$/, forbid: /from "node:/, why: "only the channel to other computers needs more than a browser has" },
  { files: "packages/{core,runtime,sandbox,protocol,holder}/src/**/*.ts", except: /\.test\.ts$/, forbid: /from "node:(net|tls|dgram|dns|https)[/"]/, why: "only the network helper touches the network" },
  { files: "packages/documents/src/**/*.ts", except: /\.test\.ts$/, forbid: /(from |import\(?\s*)"(?!marked"|\.\/)/, why: "the documents package imports only marked and its own files" },
  { files: "packages/engine/src/**/*.ts", except: /\.test\.ts$|\/git[^/]*\.ts$/, forbid: /(from |import\(?\s*)"(?!@newharness\/protocol\/engine"|just-bash\/browser"|\.\/)/, why: "the built-in shell imports only its messages, just-bash and its own files" },
  { files: "packages/engine/src/git*.ts", except: /\.test\.ts$/, forbid: /(from |import\(?\s*)"(?!@newharness\/protocol\/engine"|isomorphic-git"|ignore"|diff"|node:crypto"|node:zlib"|\.\/)/, why: "the built-in git imports only its messages, its libraries and its own files" },
  { files: "{packages/core,packages/runtime,packages/nethelper,packages/sandbox,packages/documents,packages/holder,apps}/**/*.{ts,tsx}", forbid: /(from |import\(?\s*)"(just-bash|isomorphic-git|@newharness\/engine)/, why: "the built-in shell runs only as a program of its own" },
  { files: "packages/core/src/**/*.ts", except: /\.test\.ts$|\/workspace\//, forbid: /from "@newharness\/sandbox"/, why: "the core reaches workspaces only through the workspace interface" },
  { files: "{packages,apps,tests}/**/*.{ts,tsx}", except: /^packages\/runtime\/src\/(mail|dav)(\.test)?\.ts$/, forbid: /(from|import|import\(|require\()\s*"(imapflow|nodemailer|tsdav)["/]/, why: "only mail.ts and dav.ts use the mail libraries, on connections they are given" },
  { files: "{packages,apps}/**/*.{ts,tsx}", forbid: /\bfromURL\b/, why: "a calendar is fetched through the network helper, never by the library that reads it" },
  { files: "packages/holder/src/**/*.ts", except: /\.test\.ts$/, forbid: /\b(fetch|WebSocket|EventSource)\s*\(|(from |import\(?\s*)"(node:(net|tls|dgram|dns|https?|http2)[/"]|ws"|undici)/, why: "the part that carries out calls on a runner opens no connection itself" },
  { files: "packages/holder/src/**/*.ts", forbid: /"@newharness\/core(?!\/(snapshots|folders\/mounts|workspace\/files|workspace\/search|workspace\/engines\/sandbox|workspace\/egress|workspace\/programs|workspace\/door|workspace\/protected)")/, why: "a runner uses only these parts of the core, which know nothing of the server" },
  { files: "packages/core/src/**/*.ts", forbid: /from "(react|electron|.*apps\/)/, why: "the core has no window" },
  { files: "{apps/server,apps/web,packages}/**/*.{ts,tsx}", forbid: /(from |import\(?\s*)"electron["/]/, why: "only the desktop app knows Electron, so that no server needs it" },
  { files: "apps/desktop/src/**/*.ts", except: /\.test\.ts$/, forbid: /\b(fetch|WebSocket|EventSource)\s*\(|\bnet\.request\s*\(|(from |import\(?\s*)"(node:(net|tls|dgram|dns|https?|http2)[/"]|ws"|undici)/, why: "in the desktop app only the page's own engine connects, and only to the server the person entered" },
  { files: "apps/desktop/src/**/*.ts", forbid: /\b(autoUpdater|crashReporter)\b/, why: "the desktop app reports nothing and does not update itself" },
];
// The adapter only wraps sockets the helper gives it, and mail.ts only names their type.
const allowed: Record<string, RegExp> = { "packages/runtime/src/fetch.ts": /node:(net|tls)/, "packages/runtime/src/mail.ts": /^import type .*"node:net"/ };

let failures = 0;
for (const rule of rules) {
  for (const file of globSync(rule.files, { exclude: ["**/node_modules/**"] })) {
    if (rule.except?.test(file)) continue;
    readFileSync(file, "utf8").split("\n").forEach((line, index) => {
      if (rule.forbid.test(line) && !allowed[file]?.test(line)) {
        console.error(`${file}:${index + 1}: ${rule.why}\n    ${line.trim()}`);
        failures++;
      }
    });
  }
}
// The checks of a push run what is not tagged, and have to stay fast.
const needsMore = /fixtures\/(server|harness|assistant|leaving|helper-with-web)\.ts"|storage\/database\.ts"|\.listen\(/;
for (const file of globSync("{packages,apps,tests/unit}/**/*.test.{ts,tsx}", { exclude: ["**/node_modules/**"] })) {
  const text = readFileSync(file, "utf8");
  if (!needsMore.test(text) || /^ \* @module-tag slow$/m.test(text)) continue;
  console.error(`${file}: a test with a real server, database or connection begins with a comment that holds "@module-tag slow"`);
  failures++;
}
if (failures) process.exit(1);
