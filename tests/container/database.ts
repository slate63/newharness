/** Where the records are kept: inside the container, or on a PostgreSQL server of the administrator's. Usage: node tests/container/database.ts [postgres image] */
import { spawnSync } from "node:child_process";
import { TestClient } from "../fixtures/client.ts";
import { FakeModel } from "../fixtures/fake-model.ts";
import { psql, Stack } from "./stack.ts";

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? `  [${detail.replace(/\s+/g, " ").slice(-400)}]` : ""}`); if (!ok) failures++; };
const wait = (ms: number) => new Promise((done) => { setTimeout(done, ms); });
const image = process.argv[2] ?? "postgres:18-alpine";
const model = new FakeModel(() => ({ text: "A walrus reply." }));
const backend = await model.listen(0, "0.0.0.0");
const common = { NH_MODEL_ADDRESS: `http://host.docker.internal:${(backend.address() as { port: number }).port}` };
const signedIn = async (stack: Stack, action: "setup" | "signin" = "signin") => {
  const client = new TestClient(stack.port);
  const state = await client.signIn(action, { ...(action === "setup" ? { code: stack.setupCode() } : {}), username: "ada", password: client.password });
  if (state.state !== "signed-in") throw new Error(state.problem);
  await client.connect();
  return client;
};
const run = (...args: string[]) => { const { status, stdout, stderr } = spawnSync("docker", args, { encoding: "utf8" }); return { ok: status === 0, output: `${stdout}${stderr}` }; };

// Inside the container
const inside = new Stack("nhdbin", 8110, common);
inside.remove();
inside.up();
await inside.ready();
const ada = await signedIn(inside, "setup");
const { id } = await ada.call("conversations.create", { kind: "chat" });
await ada.say(id, "Remember the word pelican, and Ålesund.");
const hidden = await ada.call("conversations.create", { kind: "chat", incognito: true });
await ada.say(hidden.id, "My zanzibar secret");
check("incognito text is on no disk while the conversation is open", !inside.exec("server", "grep -rl zanzibar /data /database /workspaces").ok);
check("PostgreSQL listens on no address", inside.exec("server", psql("SHOW listen_addresses")).output.trim() === "" && inside.exec("server", "cat /proc/net/tcp /proc/net/tcp6 | grep ' 0A ' | wc -l").output.trim() === "0");
check("search works on the real server", (await ada.call("search", { query: "alesun" })).length === 1 && (await ada.call("search", { query: "rd peli" })).length === 1);
const log = inside.compose("logs", "server");
check("the log holds nothing that was written", !/pelican|zanzibar/i.test(log));
ada.close();
inside.compose("kill", "server");
inside.up();
await inside.ready();
const back = await signedIn(inside);
check("a killed container comes back with everything", (await back.call("conversations.open", { id })).events.length > 1);
back.close();

// One folder, one server, one user
const starts = (name: string, args: string[], expected: RegExp) => {
  const from = Date.now();
  const made = run("run", "--name", "nhdbodd", "-e", "NH_ROLE=core", ...args, "newharness-server");
  const text = `${made.output}${run("logs", "nhdbodd").output}`;
  run("rm", "-f", "-v", "nhdbodd");
  check(name, !made.ok && expected.test(text) && !/^\s+at /m.test(text) && Date.now() - from < 30_000, text);
};
starts("a second container on the same database folder stays out", ["-v", "nhdbin_database:/database"], /another server is using the database folder/);
check("and the first one goes on", inside.exec("server", psql("SELECT 1")).output.trim() === "1");
inside.compose("stop");
starts("another user on that folder is told whose it is", ["-v", "nhdbin_database:/database", "--user", "1234:1234"], /belongs to user 10001.*NH_USER/s);
const mode = (value: string) => run("run", "--rm", "--user", "10001:10001", "--entrypoint", "chmod", "-v", "nhdbin_database:/database", "newharness-server", value, "/database/postgres");
const settings = (script: string) => run("run", "--rm", "--user", "10001:10001", "--entrypoint", "sh", "-v", "nhdbin_database:/database", "newharness-server", "-c", `cd /database/postgres && ${script}`);
settings("cp postgresql.conf kept && echo nonsense >> postgresql.conf");
starts("a database that cannot start ends the container at once", ["-v", "nhdbin_database:/database"], /database inside the container ended/);
settings("mv kept postgresql.conf");
mode("777");
inside.up();
await inside.ready();
check("a database folder that was opened to everyone is made private again", inside.exec("server", "stat -c %a /database/postgres").output.trim() === "700" && !/decides itself/.test(inside.compose("logs", "server")));

// On a server of the administrator's, with a certificate of its own
run("rm", "-f", "-v", "nh-postgres");
const started = run("run", "-d", "--name", "nh-postgres", "-p", "15432:5432", "-e", "POSTGRES_PASSWORD=root-secret", "--entrypoint", "sh", image, "-c",
  "mkdir -p /tls && cd /tls && (command -v openssl >/dev/null || apk add -q openssl) && openssl req -x509 -newkey rsa:2048 -nodes -days 30 -keyout key.pem -out cert.pem -subj /CN=host.docker.internal -addext subjectAltName=DNS:host.docker.internal 2>/dev/null; chown postgres key.pem; chmod 600 key.pem; exec docker-entrypoint.sh postgres -c ssl=on -c ssl_cert_file=/tls/cert.pem -c ssl_key_file=/tls/key.pem");
if (!started.ok) throw new Error(started.output);
const outsideSql = (sql: string, database = "newharness") => run("exec", "nh-postgres", "psql", "-h", "127.0.0.1", "-X", "-A", "-t", "-U", "postgres", "-d", database, "-c", sql);
for (let i = 0; i < 120 && !outsideSql("SELECT 1", "postgres").ok; i++) await wait(500);
outsideSql("CREATE ROLE assistant LOGIN PASSWORD 'pass word$1'", "postgres");
outsideSql("CREATE DATABASE newharness OWNER assistant", "postgres");
const external = { ...common, NH_DATABASE: "external", NH_DATABASE_HOST: "host.docker.internal", NH_DATABASE_PORT: "15432", NH_DATABASE_USER: "assistant", NH_DATABASE_PASSWORD: "'pass word$1'" };
const refusal = async (name: string, env: Record<string, string>, expected: RegExp) => {
  const stack = new Stack("nhdbbad", 8111, { ...external, ...env });
  stack.remove();
  stack.up();
  let text = "";
  for (let i = 0; i < 60 && !expected.test(text); i++) { await wait(500); text = stack.compose("logs", "server"); }
  check(name, expected.test(text) && !text.includes("pass word"), text.split("\n").findLast((line) => /database|NH_DATABASE/i.test(line)) ?? text);
  stack.remove();
};
await refusal("a wrong password is said plainly", { NH_DATABASE_PASSWORD: "wrong", NH_DATABASE_TLS: "off" }, /password authentication failed/);
await refusal("an unknown certificate is refused unless that is allowed", {}, /self-signed certificate/);
await refusal("a setting for an external database without the switch is not ignored", { NH_DATABASE: "internal" }, /Set NH_DATABASE=external/);

// Moving there from the database inside
inside.compose("stop", "network");
const copied = spawnSync("sh", ["-c", `docker exec nhdbin-server-1 pg_dump -h /tmp/newharness-database -U newharness --no-owner newharness | grep -v '^SET transaction_timeout' | docker exec -i -e PGPASSWORD='pass word$1' nh-postgres psql -X -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -U assistant -d newharness`], { encoding: "utf8" });
check("the database inside can be copied to the external one", copied.status === 0, copied.stderr);
inside.compose("down");
const outside = new Stack("nhdbin", 8110, { ...external, NH_DATABASE_TLS: "unverified" });
outside.up();
await outside.ready();
let client = await signedIn(outside);
check("the same server goes on with its conversations there", (await client.call("conversations.open", { id })).events.length > 1);
check("the connection is encrypted", outsideSql("SELECT bool_and(s.ssl) FROM pg_stat_ssl s JOIN pg_stat_activity a USING (pid) WHERE a.application_name = 'newharness'").output.trim() === "t");
check("no PostgreSQL runs inside", !outside.exec("server", "ps ax | grep -v grep | grep -q bin/postgres").ok);
check("the core still has no network", outside.exec("server", "ls /sys/class/net").output.trim() === "lo");
check("the network container is not given the password", !outside.exec("network", "env | grep -i password").ok);
const secret = await client.call("conversations.create", { kind: "chat", incognito: true });
await client.say(secret.id, "My zanzibar secret");
await client.say(id, "And the word ocelot.");
const dump = run("exec", "nh-postgres", "pg_dump", "-h", "127.0.0.1", "-U", "postgres", "newharness").output;
check("incognito text never goes to the external server", dump.includes("ocelot") && !dump.includes("zanzibar"));
const second = new Stack("nhdbtwo", 8112, { ...external, NH_DATABASE_TLS: "off" });
second.remove();
second.up();
await wait(8000);
check("a second server on the same database stays out", !(await new TestClient(second.port).http("GET", "/api/session").then((reply) => reply.status === 200, () => false)));
second.remove();
const reset = outside.exec("server", "node --disable-warning=ExperimentalWarning apps/server/src/reset-password.ts ada");
check("the reset command works beside the running server", /Reset code: /.test(reset.output), reset.output);

// The external server goes away for a while, in the middle of a reply and with a browser open
const talk = await client.call("conversations.create", { kind: "chat" });
const script = model.script;
model.script = () => ({ text: "slowly ".repeat(300), delayMs: 50 });
void client.call("conversations.send", { id: talk.id, text: "Take your time", attachments: [] }).catch(() => undefined);
const workspace = await client.call("workspaces.create", { name: "w", kind: "scratch" });
const job = await client.call("jobs.create", { prompt: "A long piece of work", workspaceId: workspace.id, mode: "ask" });
await wait(3000);
check("a reply and a job are under way", (await client.call("jobs.list", {})).some((entry) => entry.state === "running"));
run("stop", "nh-postgres");
const lines = () => outside.compose("logs", "--no-log-prefix").split("\n").length;
const linesBefore = lines();
const failed = await client.call("conversations.list", {}).then(() => "answered", (error: Error) => error.message);
check("while it is away, people are told so", /cannot reach its database/.test(failed), failed);
await wait(50_000);
const health = Date.now();
check("the server itself stays up and answers", (await new TestClient(outside.port).http("GET", "/health")).status === 200 && Date.now() - health < 5000 && outside.docker("inspect", "-f", "{{.State.Running}} {{.RestartCount}}", outside.container("server")).trim() === "true 0");
check("and does not fill its log", lines() - linesBefore < 60, String(lines() - linesBefore));
model.script = script;
run("start", "nh-postgres");
for (let i = 0; i < 120 && !outsideSql("SELECT 1").ok; i++) await wait(500);
let answered = false;
for (let i = 0; i < 60 && !answered; i++) { answered = await client.call("conversations.list", {}).then((list) => list.length > 0, () => false); if (!answered) { await wait(1000); if (client.closeCode !== undefined) client = await signedIn(outside).catch(() => client); } }
check("and everything works again when it is back", answered && (await client.say(id, "Still there?")).events.at(-1)?.kind === "assistant");
const cut = await client.call("conversations.open", { id: talk.id });
check("the conversation it cut short can go on", !cut.partial && (await client.say(talk.id, "Go on")).events.at(-1)?.kind === "assistant");
let state = "";
for (let i = 0; i < 60 && state !== "finished"; i++) { await wait(1000); state = (await client.call("jobs.list", {})).find((entry) => entry.id === job.id)?.state ?? "gone"; }
check("the job it cut short goes on by itself and finishes", state === "finished", state);
check("without a restart of the container", outside.docker("inspect", "-f", "{{.RestartCount}}", outside.container("server")).trim() === "0");
const entries = await client.call("privacy.log", {}) as { purpose: string; host: string }[];
check("the connection log shows the database", entries.some((entry) => entry.purpose === "database" && entry.host === "host.docker.internal"));
client.close();
outside.compose("stop");

// The connection is lost without a word, as when the machine loses power
const dropped = new Stack("nhdbdrop", 8113, { ...external, NH_DATABASE_HOST: "nh-postgres", NH_DATABASE_PORT: "5432", NH_DATABASE_TLS: "unverified" });
dropped.remove();
dropped.up();
run("network", "connect", "nhdbdrop_default", "nh-postgres");
await dropped.ready();
const there = await signedIn(dropped);
run("network", "disconnect", "-f", "nhdbdrop_default", "nh-postgres");
const silence = Date.now();
const silent = await there.call("conversations.list", {}).then(() => "answered", (error: Error) => error.message);
check("a database that falls silent holds the server up for seconds only", /cannot reach its database/.test(silent) && Date.now() - silence < 20_000, `${silent} ${Math.round((Date.now() - silence) / 1000)} s`);
run("network", "connect", "nhdbdrop_default", "nh-postgres");
let again = false;
for (let i = 0; i < 90 && !again; i++) { again = await there.call("conversations.list", {}).then(() => true, () => false); if (!again) await wait(1000); }
check("and it goes on when the database is reachable again", again);
there.close();
run("network", "disconnect", "-f", "nhdbdrop_default", dropped.container("network"));
run("rm", "-f", dropped.container("network"), dropped.container("server"));
const held = outsideSql("SELECT count(*) FROM pg_stat_activity WHERE application_name = 'newharness'").output.trim();
const from = Date.now();
dropped.up();
await dropped.ready().catch(() => dropped.ready());
check("a server that lost power gets its database back", held === "1", `${held} old connection, ${Math.round((Date.now() - from) / 1000)} s`);
run("network", "disconnect", "-f", "nhdbdrop_default", "nh-postgres");
dropped.remove();
outside.remove();
run("rm", "-f", "-v", "nh-postgres");
backend.closeAllConnections();
backend.close();
process.exit(failures ? 1 : 0);
