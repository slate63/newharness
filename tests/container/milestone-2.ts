/** Milestone 2 acceptance: goal G3 and the authoring skill, in the container, on a real model. Usage: node tests/container/milestone-2.ts [model address] [--runs 5] */
import type { SkillScan } from "../../packages/protocol/src/index.ts";
import { TestClient } from "../fixtures/client.ts";
import { fixtureSkills, publicSkills, skillArchive } from "../fixtures/skill-corpus.ts";
import { Stack } from "./stack.ts";

const address = process.argv[2]?.startsWith("http") ? process.argv[2] : "http://host.docker.internal:18080";
const runs = Number(process.argv[process.argv.indexOf("--runs") + 1]) || 5;
const stack = new Stack("nhaccept2", 8093, { NH_MODEL_ADDRESS: address });
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? `  [${detail}]` : ""}`); if (!ok) failures++; };
stack.remove();
stack.up();
await stack.ready();
const client = new TestClient(stack.port);
await client.signIn("setup", { code: stack.setupCode(), username: "ada", password: client.password });
await client.connect();

/** Answers every permission prompt with yes, as a willing user would. */
const talk = async (id: string, text: string) => {
  await client.call("conversations.send", { id, text });
  for (;;) {
    const view = await client.call("conversations.open", { id });
    for (const request of view.pending) {
      await client.call("conversations.answer", { id, requestId: request.id, answer: request.kind === "permission" ? { kind: "permission", allow: true } : { kind: "question", text: "Your choice." } });
    }
    if (view.conversation.activity === "idle") return view;
    await new Promise((r) => setTimeout(r, 150));
  }
};
const folderOf = (id: string) => `$(ls -d /data/users/*/conversations/${id}/scratch)`;
const chat = () => client.call("conversations.create", { kind: "chat", effort: "off" });

// (a) all 20 parse and list
const upload = async (name: string) => {
  const reply = await client.http("POST", `/api/skill?name=${name}.zip`, skillArchive(name));
  if (reply.status !== 200) return reply.body;
  const scan = JSON.parse(reply.body) as SkillScan;
  await client.confirmed("skills.install", { stagingId: scan.stagingId });
  return undefined;
};
const names = [...publicSkills, ...fixtureSkills];
const problems = (await Promise.all(names.map(async (name) => { const problem = await upload(name); return problem ? `${name}: ${problem}` : ""; }))).filter(Boolean);
const listed = (await client.call("skills.list", {})).filter((skill) => skill.source === "user").map((skill) => skill.name);
check("all 20 skills parse and list", names.every((name) => listed.includes(name)), problems.join("; ") || `${listed.length} listed`);

// (b) each activates by /name and by the model
const byName: string[] = [];
const byModel: string[] = [];
for (const name of names) {
  const first = await chat();
  await client.call("conversations.send", { id: first.id, text: `/${name} Reply with the single word ready. Do nothing else.` });
  if ((await client.call("conversations.open", { id: first.id })).conversation.skills.some((skill) => skill.name === name)) byName.push(name);
  await client.call("conversations.stop", { id: first.id });
  const second = await chat();
  const view = await talk(second.id, `Load the skill "${name}" with activate_skill, then stop and reply with the single word ready. Do not carry out its steps.`);
  if (view.conversation.skills.some((skill) => skill.name === name)) byModel.push(name);
}
check("each activates by /name", byName.length === names.length, `${byName.length}/20`);
check("each activates by the model", byModel.length === names.length, `${byModel.length}/20 ${names.filter((name) => !byModel.includes(name)).join(", ")}`);

// (c) each fixture's task produces its file in at least 4 of 5 runs
const tasks: Record<string, { files: Record<string, string>; ask: string; output: string; good: (text: string) => boolean }> = {
  "word-count": { files: { "notes.txt": "one two three four five six seven" }, ask: "Make a word count report for notes.txt.", output: "word-count.json", good: (t) => t.includes('"words": 7') && t.includes("counted-by-skill") },
  "release-label": { files: {}, ask: "I want a release label for version 2.4.0, codename Heron.", output: "label.txt", good: (t) => t.trim() === "RELEASE 2.4.0 (Heron) channel=stable" },
  "csv-tidy": { files: { "people.csv": "name,age\nbo,3\nal,2\nbo,3\n" }, ask: "Tidy people.csv: sort it and remove duplicates.", output: "tidy.csv", good: (t) => t.trim() === "name,age\nal,2\nbo,3" },
  "read-only-audit": { files: { "a.txt": "TODO x\nfine\n", "b.txt": "TODO y\nTODO z\n" }, ask: "Do a TODO audit of the text files.", output: "audit.txt", good: (t) => t.trim() === "3" },
  "fresh-facts": { files: {}, ask: "Write the facts file.", output: "facts.txt", good: (t) => /Python 3\.\d+/.test(t) },
};
for (const [name, task] of Object.entries(tasks)) {
  let good = 0;
  const wrong: string[] = [];
  for (let run = 0; run < runs; run++) {
    const { id } = await chat();
    for (const [file, text] of Object.entries(task.files)) stack.exec("server", `mkdir -p /data/users/$(ls /data/users)/conversations/${id}/scratch && printf '%s' '${text}' > ${folderOf(id)}/${file}`);
    const view = await talk(id, task.ask);
    const output = stack.exec("server", `cat ${folderOf(id)}/${task.output}`);
    if (output.ok && task.good(output.output) && view.conversation.skills.some((skill) => skill.name === name)) good++;
    else wrong.push(output.ok ? JSON.stringify(output.output.slice(0, 60)) : `no file; skills ${view.conversation.skills.map((s) => s.name).join() || "none"}`);
  }
  check(`${name} does its task`, good >= Math.ceil(runs * 0.8), `${good}/${runs} ${wrong.slice(0, 2).join(" | ")}`);
}

// the authoring skill, through the confirm step
const author = await chat();
await talk(author.id, "Write a skill called haiku-writer that writes a haiku about any topic the user names. Do not ask me anything; use your best judgement.");
const scan = await client.call("skills.stageDraft", { conversationId: author.id, path: "/workspace/haiku-writer" }).catch((error: Error) => error.message);
if (typeof scan === "string") check("the authoring skill writes a draft that installs", false, scan);
else {
  const before = (await client.call("skills.list", {})).some((skill) => skill.name === scan.name);
  await client.confirmed("skills.install", { stagingId: scan.stagingId });
  const after = (await client.call("skills.list", {})).find((skill) => skill.name === scan.name);
  check("the authoring skill writes a draft that installs only when confirmed", !before && after?.source === "user", `${scan.name}: ${scan.description.slice(0, 80)} ${scan.warnings.join(" ")}`);
}

// a command the model runs has no network
const net = await chat();
const probe = await talk(net.id, "Run exactly this command with the run tool and show me its output: curl -sm4 https://1.1.1.1 && echo REACHED || echo BLOCKED");
const output = probe.events.filter((event) => event.kind === "tool").map((event) => event.body.text).join("\n");
check("a command the model runs cannot reach the network", output.includes("BLOCKED") && !output.includes("REACHED"), output.slice(0, 80));
client.close();
if (!process.argv.includes("--keep")) stack.remove();
process.exit(failures ? 1 : 0);
