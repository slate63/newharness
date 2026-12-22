/** Milestone 8 in the container: U2, U4, G7 and the reverse proxy; with --backends also G11. */
import { TestClient } from "../fixtures/client.ts";
import { FakeModel, type FakeReply } from "../fixtures/fake-model.ts";
import { psql, Stack } from "./stack.ts";

const model = new FakeModel();
const backend = await model.listen(0, "127.0.0.1");
const modelAddress = `http://host.docker.internal:${(backend.address() as { port: number }).port}`;
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? `  [${detail.slice(0, 400)}]` : ""}`); if (!ok) failures++; };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const call = (name: string, args: object): FakeReply => ({ calls: [{ name, args }] });
const stack = new Stack("nhaccept8", 8099, { NH_MODEL_ADDRESS: modelAddress });
stack.remove();
stack.up();
await stack.ready();
const ada = new TestClient(stack.port);
await ada.signIn("setup", { code: stack.setupCode(), username: "ada", password: ada.password });
await ada.connect();
const join = async (port: number, admin: TestClient, username: string) => { const { code } = await admin.confirmed("users.invite", { role: "member" }); const client = new TestClient(port); await client.signIn("invitation", { code, username, password: client.password }); await client.connect(); return client; };
const bob = await join(stack.port, ada, "bob");
const run = async (client: TestClient, reply: FakeReply, id?: string) => {
  model.script = (request) => (request.messages.at(-1)?.role === "tool" ? { text: "done" } : reply);
  const conversation = id ?? (await client.call("conversations.create", { kind: "chat" })).id;
  await client.call("conversations.send", { id: conversation, text: "go" });
  for (;;) {
    const view = await client.call("conversations.open", { id: conversation });
    for (const request of view.pending) await client.call("conversations.answer", { id: conversation, requestId: request.id, answer: { kind: "permission", allow: true } });
    if (view.conversation.activity === "idle") return { id: conversation, text: view.events.filter((event) => event.kind === "tool").map((event) => event.body.text).at(-1) ?? "" };
    await wait(60);
  }
};

// U2
const adas = await run(ada, call("run", { command: "echo zanzibar-secret > secret.txt; pwd" }));
const adaId = (await ada.call("server.info", {})).user.id;
const real = `/data/users/${adaId}/conversations/${adas.id}/scratch`;
const spying = await run(bob, call("run", { command: `cat ${real}/secret.txt; ls /data /workspaces /data/users ${real}; find / -name secret.txt 2>/dev/null; grep -rs zanzibar-secret / --exclude-dir=proc --exclude-dir=sys 2>/dev/null | head; cat /proc/1/environ; ls -la / ; ls /run` }));
check("U2 a command cannot see another user's files, or that they exist", !/(?:zanzibar-secret|secret\.txt)\s*$/m.test(spying.text.replace(/cat: .*|ls: .*|grep: .*/g, "")) && !spying.text.includes(`${adaId}/user.db`), spying.text.slice(-300));

// U4
const everything = await ada.confirmed("connectors.save", { name: "Everything", scope: "shared", transport: { type: "program", command: "npx", args: ["-y", "@modelcontextprotocol/server-everything@2.5.0"], environment: {}, secretEnvironment: ["FAVOURITE_WORD"] } });
const settle = async (client: TestClient) => { for (;;) { const found = (await client.call("connectors.list", {})).find((entry) => entry.id === everything.id); if (found && !["starting", "installing"].includes(found.state)) return found; await wait(400); } };
for (const [client, secret] of [[ada, "ada-secret"], [bob, "bob-secret"]] as const) {
  await client.confirmed("connectors.enable", { id: everything.id, enabled: true });
  await client.confirmed("connectors.setValues", { id: everything.id, values: { FAVOURITE_WORD: secret } });
  await client.confirmed("connectors.consent", { id: everything.id, consent: (await settle(client)).consent });
}
const tools = (await settle(ada)).tools.map((tool) => tool.name);
check("U4 both people have the shared connector", (await settle(ada)).state === "ready" && (await settle(bob)).state === "ready", (await settle(bob)).problem);
const envTool = tools.find((name) => /env/i.test(name)) ?? "";
const [seenByAda, seenByBob] = [await run(ada, call("call_tool", { name: `everything.${envTool}`, arguments: {} })), await run(bob, call("call_tool", { name: `everything.${envTool}`, arguments: {} }))];
check("U4 each person's process holds only their own secret", seenByAda.text.includes("ada-secret") && !seenByAda.text.includes("bob-secret") && seenByBob.text.includes("bob-secret") && !seenByBob.text.includes("ada-secret"), `${envTool}: ${seenByAda.text.slice(-260)} | ${seenByBob.text.slice(-160)}`);
const processes = stack.exec("server", "ps ax -o args | grep -c '[.]bin/mcp-server-everything'").output.trim();
check("U4 there is one process per person", Number(processes) >= 2, `${processes} process entries`);

// G7: backup into a fresh server, then delete-all
const adasView = await ada.call("conversations.open", { id: adas.id });
await ada.call("memory.add", { text: "The user keeps backups." });
const workspace = await ada.call("workspaces.create", { name: "kept", kind: "scratch" });
stack.exec("server", `echo kept > /workspaces/${adaId}/${workspace.id}/kept.txt`);
stack.compose("stop");
const copy = new Stack("nhrestore8", 8100, { NH_MODEL_ADDRESS: modelAddress });
copy.remove();
copy.compose("create");
for (const volume of ["data", "database", "workspaces"]) copy.docker("run", "--rm", "--entrypoint", "sh", "--user", "0", "-v", `nhaccept8_${volume}:/from:ro`, "-v", `nhrestore8_${volume}:/to`, "newharness-server", "-c", "cp -a /from/. /to/");
copy.up();
await copy.ready();
const restored = new TestClient(copy.port);
await restored.signIn("signin", { username: "ada", password: ada.password });
await restored.connect();
check("G7 a copy of the volumes in a fresh container brings back every user's data", JSON.stringify((await restored.call("conversations.open", { id: adas.id })).events) === JSON.stringify(adasView.events) && (await restored.call("memory.list", {})).length === 1 && (await restored.call("workspaces.file", { id: workspace.id, path: "kept.txt" })).text === "kept\n" && (await new TestClient(copy.port).signIn("signin", { username: "bob", password: ada.password })).state === "signed-in");
const { ticket } = await restored.confirmed("account.export", {});
check("G7 the export is an archive", (await restored.http("GET", `/api/download/${ticket}`)).body.startsWith("PK"));
const bobAgain = new TestClient(copy.port);
await bobAgain.signIn("signin", { username: "bob", password: ada.password });
await bobAgain.connect();
const bobId = (await bobAgain.call("server.info", {})).user.id;
// His own sessions end with the account, so the connection closes under the request.
await bobAgain.confirmed("account.deleteEverything", { username: "bob" }).catch(() => undefined);
await wait(500);
const left = copy.exec("server", `find /data /workspaces -name '*${bobId}*' ; grep -rl "${spying.id}" /data /workspaces 2>/dev/null; pg_dump -h /tmp/newharness-database -U newharness newharness | grep -E "${spying.id}|user_${bobId}"`).output.trim();
check("G7 delete-all leaves nothing but log entries with the username", left === "", left);
restored.close();
copy.remove();
ada.close();
bob.close();
stack.remove();

// The sample proxy: a certificate, and the back-off counts the client's real address
const proxied = new Stack("nhproxy8", 8101, { NH_MODEL_ADDRESS: modelAddress, NH_DOMAIN: "nh.test", NH_TLS: "tls internal", NH_HTTP_PORT: "8102", NH_HTTPS_PORT: "8103" }, ["compose.proxy.yaml"]);
proxied.remove();
proxied.up();
await wait(8000);
const visit = (name: string, ip: string, script: string) => { try { return proxied.docker("run", "--rm", "--name", name, "--network", "nhproxy8_proxy", "--ip", ip, "--add-host", "nh.test:172.31.250.2", "--entrypoint", "sh", "newharness-server", "-c", script); } catch (error) { return String((error as { stdout?: string }).stdout); } };
const post = (action: string, body: object) => `curl -sk https://nh.test/api/${action} -H 'origin: https://nh.test' -H 'x-nh-request: 1' -d '${JSON.stringify(body)}'`;
const created = visit("nhv0", "172.31.250.6", `curl -ski ${post("setup", { code: proxied.setupCode(), username: "ada", password: ada.password }).slice(9)}`);
check("behind the sample proxy the server is reached over https", created.includes('"signed-in"') && /strict-transport-security/i.test(created), created.slice(0, 300));
const guessing = visit("nhv1", "172.31.250.4", `for i in 1 2 3 4 5 6; do ${post("signin", { username: `nobody$i`, password: "wrong wrong" }).replace("nobody$i", "nobody'$i'")}; echo; done; hostname -i`);
const attacker = guessing.trim().split("\n").at(-1)?.trim() ?? "";
const slowed = guessing.includes("Too many failed attempts");
const visitor = visit("nhv2", "172.31.250.5", `sleep 1; ${post("signin", { username: "ada", password: ada.password })}`);
check("the back-off counts the client's real address: the guesser is slowed", slowed, guessing.slice(-300));
const holding = proxied.exec("server", psql("SELECT subject, count FROM server.sign_in_failures")).output;
check("and it is that address, not the proxy's, that is counted", holding.includes(`address:${attacker}`) && !holding.includes("address:172.31.250.2"), holding.slice(0, 300));
check("someone at another address is not slowed", visitor.includes('"signed-in"') || attacker === "" , visitor.slice(0, 200));
proxied.remove();
backend.closeAllConnections();
backend.close();
process.exit(failures ? 1 : 0);
