/** Goal G11: each outside backend lists its models and completes a chat, as a shared connection and as a member's personal one, in its own kind and in the Anthropic-style format. */
import { TestClient } from "../fixtures/client.ts";
import { Stack } from "./stack.ts";

const programs = [
  { name: "llama.cpp", kind: "llamacpp", address: "http://host.docker.internal:18080", model: undefined }, { name: "LM Studio", kind: "lmstudio", address: "http://host.docker.internal:1234", model: process.env.NH_LMSTUDIO_MODEL ?? "prism-ml/bonsai-27b" },
  { name: "Ollama", kind: "ollama", address: "http://host.docker.internal:11435", model: undefined },
] as const;
const backends = programs.flatMap((program) => [program, { ...program, name: `${program.name} in the Anthropic-style format`, kind: "anthropic" as const }]);
const stack = new Stack("nhbackends", 8104);
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? `  [${detail.slice(0, 300)}]` : ""}`); if (!ok) failures++; };
stack.remove();
stack.up();
await stack.ready();
const ada = new TestClient(stack.port);
await ada.signIn("setup", { code: stack.setupCode(), username: "ada", password: ada.password });
await ada.connect();
const { code } = await ada.confirmed("users.invite", { role: "member" });
const bob = new TestClient(stack.port);
await bob.signIn("invitation", { code, username: "bob", password: bob.password });
await bob.connect();
for (const backend of backends) {
  for (const [client, scope] of [[ada, "shared"], [bob, "personal"]] as const) {
    const saved = await client.confirmed("models.saveConnection", { name: `${backend.name} ${scope}`, kind: backend.kind, address: backend.address, scope, enabled: true, allowPrivate: scope === "shared" }).catch((error: Error) => error);
    if (saved instanceof Error) { check(`${backend.name}, ${scope}`, false, saved.message); continue; }
    const model = saved.models.find((entry) => entry.id === backend.model) ?? saved.models.find((entry) => entry.purpose === "chat");
    if (!model) { check(`${backend.name}, ${scope}`, false, saved.problem ?? "no models"); continue; }
    const probe = await client.call("models.probe", { connectionId: saved.id, model: model.id });
    const { id } = await client.call("conversations.create", { kind: "chat", effort: "off", model: { connectionId: saved.id, model: model.id } });
    const last = (await client.say(id, "Reply with the single word pineapple.")).events.at(-1);
    const body = last?.kind === "assistant" ? last.body : undefined;
    check(`${backend.name}, ${scope}: lists ${saved.models.length} models and completes a chat`, /pineapple/i.test(body?.text ?? "") && body?.finish === "stop", `${model.id}; ${body?.text.slice(0, 40) ?? ""} ${body?.problem ?? ""}; ${probe.detail} cache ${probe.cache}, window ${probe.contextSize}`);
  }
}
check("nobody else sees a personal connection", !(await ada.call("models.connections", {})).some((connection) => connection.name.endsWith("personal")));
ada.close();
bob.close();
if (!process.argv.includes("--keep")) stack.remove();
process.exit(failures ? 1 : 0);
