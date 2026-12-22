/** Milestone 3 on a real model: 16 of 20 answers cite the right file; a memory is used correctly in 9 of 10 new conversations. Usage: node tests/conformance/knowledge.ts [chat address] [embedding address] */
import { corpus, memoryCases, questions } from "../fixtures/retrieval.ts";
import { startTestServer } from "../fixtures/server.ts";

const chat = process.argv[2] ?? "http://127.0.0.1:18080";
const embedding = process.argv[3] ?? "http://127.0.0.1:18082";
const server = await startTestServer({ env: { NH_MODEL_ADDRESS: chat } });
const client = await server.administrator();
const extra = await client.confirmed("models.saveConnection", { name: "Embeddings", kind: "llamacpp", address: embedding, scope: "shared", enabled: true, allowPrivate: true });
await client.call("models.setRoles", { embedding: { connectionId: extra.id, model: extra.models[0]?.id ?? "" } });
let failures = 0;
const report = (name: string, passed: number, of: number, floor: number, wrong: string[]) => { console.log(`${passed >= floor ? "pass" : "FAIL"}  ${name}: ${passed}/${of} (floor ${floor})${wrong.length ? `  [${wrong.slice(0, 5).join(" | ")}]` : ""}`); if (passed < floor) failures++; };

const project = await client.call("projects.create", { name: "Handbook" });
const started = Date.now();
for (const file of corpus) await client.http("POST", `/api/project-file?project=${project.id}&name=${file.name}`, file.text);
await new Promise((resolve) => setTimeout(resolve, 8000));
console.log(`      indexed ${corpus.length} files in ${((Date.now() - started) / 1000).toFixed(0)} s`);
let cited = 0;
let right = 0;
const missed: string[] = [];
for (const question of questions) {
  const { id } = await client.call("conversations.create", { kind: "chat", projectId: project.id, effort: "off" });
  const last = (await client.say(id, question.ask)).events.at(-1);
  const body = last?.kind === "assistant" ? last.body : undefined;
  if (body?.sources?.includes(question.file)) cited++; else missed.push(`${question.file} got ${body?.sources?.join() ?? "none"}`);
  if (question.expect.test(body?.text ?? "")) right++;
}
report("Answers cite the correct file", cited, questions.length, 16, missed);
console.log(`      answers with the right fact: ${right}/${questions.length}`);

let used = 0;
const wrong: string[] = [];
for (const item of memoryCases) {
  await client.call("memory.forgetEverything", {});
  const first = await client.call("conversations.create", { kind: "chat", effort: "off" });
  await client.say(first.id, `Please remember this for future conversations: ${item.memory.replace(/^The user's/, "My").replace(/^The user is/, "I am").replace(/^The user/, "I")}`);
  const [proposal] = await client.call("memory.proposals", {});
  if (!proposal) { wrong.push(`no proposal: ${item.memory}`); continue; }
  await client.call("memory.decide", { id: proposal.id, accept: true });
  const second = await client.call("conversations.create", { kind: "chat", effort: "off" });
  const last = (await client.say(second.id, item.ask)).events.at(-1);
  const text = last?.kind === "assistant" ? last.body.text : "";
  if (item.expect.test(text)) used++; else wrong.push(`${item.ask} → ${text.slice(0, 60)}`);
}
report("An approved fact is used correctly in a new conversation", used, memoryCases.length, 9, wrong);
client.close();
await server.stop();
process.exit(failures ? 1 : 0);
