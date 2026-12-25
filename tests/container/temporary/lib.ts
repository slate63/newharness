/* oxlint-disable typescript/no-explicit-any */
/** TEMPORARY. What the proofs of a runner in real containers share: the image as a server whose kernel can do less, and as a runner started as the dialog says. */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { TestClient } from "../../fixtures/client.ts";
import { FakeModel, type FakeRequest } from "../../fixtures/fake-model.ts";

export { sleep, TestClient };
const began = Date.now();
export const sh = (command: string, input?: string) => { const r = spawnSync("bash", ["-c", command], { encoding: "utf8", maxBuffer: 1e9, ...(input === undefined ? {} : { input }) }); return { ok: r.status === 0, output: `${r.stdout}${r.stderr}`, out: r.stdout.trim() }; };
export const must = (command: string) => { const r = sh(command); if (!r.ok) { console.log(`FAIL ${command.slice(0, 300)}\n${r.output}`); end(1); } return r.out; };
export const logs = (name: string) => sh(`docker logs ${name}`).output;
export const end = (code: number): never => { if (code) for (const name of sh("docker ps -a --format '{{.Names}}'").out.split("\n").filter(Boolean)) console.log(`--- log of ${name}\n${logs(name).slice(-6000)}`); console.log(`${code ? "FAILED" : "ALL PASSED"} after ${Math.round((Date.now() - began) / 1000)} s`); process.exit(code); };
const short = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v) ?? "").slice(0, 2500);
export const say = (ok: unknown, what: string, more: unknown = "") => { console.log(`${ok ? "pass" : "FAIL"}  ${what}  (${Math.round((Date.now() - began) / 1000)} s)`, ok ? "" : short(more)); if (!ok) end(1); };
export const note = (what: string, more: unknown = "") => { console.log(`      ${what} ${short(more)}`); };
export const until = async <T>(what: string, get: () => T | Promise<T>, ms = 60_000, last: () => unknown = () => ""): Promise<NonNullable<T>> => { const over = Date.now() + ms; for (;;) { const v = await get(); if (v) return v as NonNullable<T>; if (Date.now() > over) { console.log(`FAIL  never: ${what}`, short(await last())); return end(1); } await sleep(200); } };

export const host = sh("hostname -I").out.split(" ")[0] as string;
const textOf = (content: any): string => (typeof content === "string" ? content : (content ?? []).map((p: any) => p.text ?? "").join("\n"));
/** The person's message says which tool it calls, once. */
export const model = new FakeModel((request: FakeRequest) => {
  const last = request.messages.at(-1);
  const found = last?.role === "tool" ? null : /DO(\{.*\})OD/s.exec(textOf(last?.content));
  return found ? { calls: [JSON.parse(found[1] as string)] } : { text: "Done." };
});
await model.listen(8099, "0.0.0.0");

/** The first command under a heading of README.md, as it is written, but for the image and more options. */
export const readme = (heading: string, options = ""): string => {
  const command = /```bash\n(docker run[\s\S]*?)```/.exec(readFileSync("README.md", "utf8").split(`\n${heading}\n`)[1] as string)?.[1] as string;
  return command.replaceAll("ghcr.io/slate63/newharness-server:edge", "newharness-server").replace("docker run -d", `docker run -d ${options}`);
};
/** A kernel without system call filters, as tests/container/readme-commands.sh makes it. */
export function oldKernel(): string {
  const profile = JSON.parse(readFileSync("apps/server/security/seccomp.json", "utf8"));
  for (const each of profile.syscalls) if (each.action === "SCMP_ACT_ALLOW") each.names = each.names.filter((n: string) => !["prctl", "seccomp"].includes(n));
  profile.syscalls.push({ names: ["prctl"], action: "SCMP_ACT_ERRNO", errnoRet: 22, args: [{ index: 0, value: 22, op: "SCMP_CMP_EQ" }] }, { names: ["prctl"], action: "SCMP_ACT_ALLOW", args: [{ index: 0, value: 22, op: "SCMP_CMP_NE" }] });
  writeFileSync("/tmp/old-kernel.json", JSON.stringify(profile));
  return "--security-opt seccomp=/tmp/old-kernel.json";
}
export const serverOptions = () => `${oldKernel()} -e NH_MODEL_ADDRESS=http://${host}:8099 -e NH_RUNNER_IMAGE=newharness-server`;
export const person = () => new TestClient(8080, `http://${host}:8080`, `${host}:8080`);
export const answers = () => until("the server answers", async () => { try { return (await person().http("GET", "/api/session")).status === 200; } catch { return false; } }, 90_000);
export async function startServer(command = readme("## Start it with `docker run`", serverOptions())): Promise<TestClient> {
  must(command);
  const code = await until("the setup code", () => /Setup code: (\S+)/.exec(logs("newharness"))?.[1], 90_000);
  await answers();
  say(/Command sandbox: not available/.test(logs("newharness")), "the server cannot confine programs", logs("newharness"));
  const ada = person();
  await ada.signIn("setup", { code, username: "ada", password: ada.password });
  await ada.connect();
  await until("a model", async () => (await ada.call("models.connections", {})).some((m) => m.models.length));
  return ada;
}
export async function invite(ada: TestClient, username: string): Promise<TestClient> {
  const { code } = await ada.confirmed("users.invite", { role: "member" });
  const client = person();
  await client.signIn("invitation", { code, username, password: client.password });
  await client.connect();
  return client;
}
/** The same image with another version in it, as the next one would have. */
export const nextImage = (tag: string) => {
  writeFileSync("/tmp/next.mjs", 'import { readFileSync, writeFileSync } from "node:fs"; const f = "/app/apps/server/package.json"; writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), version: "0.1.99" }));');
  writeFileSync("/tmp/next.Dockerfile", "FROM newharness-server\nCOPY next.mjs /tmp/next.mjs\nRUN node /tmp/next.mjs && rm /tmp/next.mjs\n");
  must(`mkdir -p /tmp/next && cp /tmp/next.mjs /tmp/next/ && docker build -q -t ${tag} -f /tmp/next.Dockerfile /tmp/next`);
};
/** As the guide says for a host with AppArmor. */
export const guideBlock = (after: string): string => /```(?:bash)?\n([\s\S]*?)```/.exec(readFileSync("docs/guide/computers.md", "utf8").split(after)[1] as string)?.[1]?.replace(/^ {3}/gm, "").replaceAll("ghcr.io/slate63/newharness-server:edge", "newharness-server") as string;
export const loadProfile = () => { must(guideBlock("Load the profile from the image")); };
export const withProfile = (command: string) => command.replace("docker run -d", "docker run -d --security-opt apparmor=newharness");
export const inNewFolder = (command: string) => sh(`cd "$(mktemp -d)" && ${command}`);
export const devices = (c: TestClient) => c.call("devices.list", {}) as Promise<any[]>;
export const isOnline = (c: TestClient, online = true, id?: string) => until(`the runner is ${online ? "" : "not "}online`, async () => { try { return (await devices(c)).find((d) => (id === undefined || d.id === id) && d.online === online && (!online || d.abilities.length)); } catch { return undefined; } }, 90_000, () => devices(c));
export async function addRunner(c: TestClient): Promise<any> {
  const { command } = await c.confirmed("devices.pair", { kind: "runner" }) as any;
  loadProfile();
  const started = inNewFolder(withProfile(command));
  say(started.ok, "the command of the dialog starts a container", started.output);
  const device = await isOnline(c);
  say(true, "and the runner joins");
  return device;
}
export async function workspace(c: TestClient, on: string | null, files: Record<string, string> = {}) {
  const { id } = await c.call("workspaces.create", { name: "project", kind: "scratch" }) as any;
  for (const [path, text] of Object.entries(files)) await c.call("workspaces.saveFile", { id, path, text, base: null } as any);
  if (on) await c.call("workspaces.update", { id, commandsOn: on });
  const conversation = (await c.confirmed("conversations.create", { kind: "agent", workspaceId: id, mode: "auto-run" })).id;
  return { id, conversation, file: async (path: string) => { try { return (await c.call("workspaces.file", { id, path }) as any).text as string; } catch (e) { return `(${String(e)})`; } }, chosen: async () => ((await c.call("workspaces.list", {})).find((w) => w.id === id) as any)?.commandsOn ?? null };
}
/** The person writes, and the model calls this tool. */
export const send = (c: TestClient, conversation: string, name: string, args: object) => c.call("conversations.send", { id: conversation, text: `DO${JSON.stringify({ name, args })}OD` });
export const view = (c: TestClient, conversation: string) => c.call("conversations.open", { id: conversation }) as Promise<any>;
/** The last result of a tool once the conversation is at rest. A card for a permission is agreed to; one that waits for a computer is not. */
export async function result(c: TestClient, conversation: string, ms = 150_000): Promise<any> {
  const over = Date.now() + ms;
  for (;;) {
    const v = await view(c, conversation);
    for (const request of v.pending) if (request.kind === "permission") await c.call("conversations.answer", { id: conversation, requestId: request.id, answer: { kind: "permission", allow: true } });
    if (v.conversation.activity === "idle") return v.events.findLast((e: any) => e.kind === "tool")?.body;
    if (Date.now() > over) { say(false, "the conversation comes to rest", [v.conversation.activity, v.pending, v.events.slice(-2)]); }
    await sleep(150);
  }
}
export async function run(c: TestClient, conversation: string, command: string): Promise<any> { await send(c, conversation, "run", { command }); return result(c, conversation); }
export const waits = (c: TestClient, conversation: string) => until("a card that waits for the computer", async () => (await view(c, conversation)).pending.find((p: any) => p.kind === "device"), 60_000, () => view(c, conversation));
export const onRunner = (command: string) => sh(`docker exec -u 0 newharness-runner sh -c '${command}'`).out;
export const copies = () => Number(onRunner("ls -d /data/runner/servers/*/copies/* 2>/dev/null | wc -l"));
export const processes = () => onRunner(`for f in /proc/[0-9]*/cmdline; do tr "\\\\0" " " < $f 2>/dev/null; echo; done`).split("\n").filter((l) => /^(node|\/usr\/bin\/python3?|python3?|\/install)\S* .*\/?install\//.test(l) || /^\/install\//.test(l));
