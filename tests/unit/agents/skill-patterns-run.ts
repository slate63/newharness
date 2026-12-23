import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { Skills } from "../../../packages/core/src/skills/service.ts";
import { writeTool } from "../../../packages/core/src/tools/files.ts";
import { Engines } from "../../../packages/core/src/workspace/engines/engines.ts";
import { Workspaces } from "../../../packages/core/src/workspace/registry.ts";
import { createHarness } from "../../fixtures/harness.ts";

/**
 * Run by `skill-patterns.test.ts` as a program of its own, because a pattern that never ends could be stopped in no
 * other way. The skills come on the standard input, with their patterns; the model writes the file that is the argument.
 */
const skills = JSON.parse(await text(process.stdin)) as Record<string, string[]>;
const path = process.argv[2] as string;

let took = 0;
const workspaces = new Workspaces(new Engines());
const h = await createHarness(
  (request) => (request.messages.some((message) => message.role === "tool") ? { text: "Written." } : { calls: [{ name: "write", args: { path, content: "x\n" } }] }),
  { tools: () => [writeTool(h.spaces, workspaces)], afterTools: async (space, conversation, calls) => {
    library.library(space).usable(null);
    const started = performance.now();
    try { return library.offerByPath(space, conversation, calls); } finally { took = performance.now() - started; }
  } },
);
h.connectFiles(workspaces);
const library = new Skills(join(h.dir, "bundled"), h.spaces, workspaces);
for (const [name, paths] of Object.entries(skills)) {
  mkdirSync(join(h.dir, "bundled", name), { recursive: true });
  writeFileSync(join(h.dir, "bundled", name, "SKILL.md"), `---\nname: ${name}\ndescription: Does ${name}.\npaths: ${JSON.stringify(paths)}\n---\nDo it.`);
}
const { id } = h.create({ mode: "accept-edits" });
await h.say(id, "Write it.");
const events = h.ada.storeFor(id).path(id);
console.log(JSON.stringify({
  active: library.library(h.ada).usable(null).map((skill) => skill.name),
  wrote: events.flatMap((event) => (event.kind === "tool" ? [event.body.ok] : [])),
  offers: events.flatMap((event) => (event.kind === "notice" ? [event.body.label] : [])),
  reply: h.reply(id)?.body.text,
  took,
}));
process.exit(0);
