// Works until it is killed. Says "go" once the work begins.
import { Folder, numbers, sha } from "./work.ts";
const [root = "", store = "", seed = "0", kind = ""] = process.argv.slice(2);
const folder = new Folder(root, store), random = numbers(Number(seed));
const files = () => import("@newharness/core/workspace/files").then(({ openFiles }) => openFiles(root, { caller: "model" }));
if (kind === "between") {
  // The work is what follows once everything is kept.
  await folder.undo.change(await files(), { call: "n1", ownerId: "u1", conversationId: "c1" }, { path: "a", base: folder.hash("a"), after: { hash: "0".repeat(64), bytes: 1 }, signal: new AbortController().signal }, async () => { process.kill(process.pid, "SIGKILL"); await new Promise(() => {}); });
} else if (kind === "mkdir") {
  // Ends right after the disk has made the folder, before anything of that is written down.
  const real = await files(), ending = new Proxy(real, { get: (target, name) => (name === "makeFolder" ? async (...given: Parameters<typeof real.makeFolder>) => { await target.makeFolder(...given); process.kill(process.pid, "SIGKILL"); await new Promise(() => {}); } : Reflect.get(target, name)) });
  await folder.undo.change(ending, { call: "n1", ownerId: "u1", conversationId: "c1" }, { path: "n/m/a", base: null, after: { hash: sha("new"), bytes: 3 }, signal: new AbortController().signal }, async () => {});
} else if (kind === "m-made") {
  await folder.undo.change(await files(), { call: "n1", ownerId: "u1", conversationId: "c1" }, { path: "d/n/a", base: null, after: { hash: sha("new"), bytes: 3 }, signal: new AbortController().signal }, async () => { process.kill(process.pid, "SIGKILL"); await new Promise(() => {}); });
} else if (kind.startsWith("d-")) {
  const { writeFileSync } = await import("node:fs");
  await folder.undo.change(await files(), { call: "n1", ownerId: "u1", conversationId: "c1" }, { path: "d/a", base: folder.hash("d/a"), after: { hash: sha("new"), bytes: 3 }, signal: new AbortController().signal }, async () => { if (kind === "d-after") writeFileSync(`${root}/d/a`, "new"); process.kill(process.pid, "SIGKILL"); await new Promise(() => {}); });
} else if (kind === "back") {
  for (let i = 0; i < 30; i++) await folder.random(random);
  process.send?.("go"); await folder.back("all"); process.send?.("done");
} else {
  process.send?.("go"); for (;;) await folder.random(random);
}
