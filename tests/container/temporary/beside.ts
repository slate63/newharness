/* oxlint-disable typescript/no-explicit-any */
/** TEMPORARY. A runner that is removed while the server does not run, with a database beside it. */
import { addRunner, answers, copies, end, host, logs, must, note, person, processes, readme, run, say, serverOptions, sh, sleep, startServer, until, workspace } from "./lib.ts";
must("docker run -d --name postgres -p 5432:5432 -e POSTGRES_USER=newharness -e POSTGRES_PASSWORD=choose-a-password -e POSTGRES_DB=newharness postgres:18-alpine");
await until("the database", () => sh("docker exec postgres pg_isready -h 127.0.0.1 -U newharness").ok);
const command = readFrom(); function readFrom() { const text = readme("**With your own PostgreSQL server**, version 15 or later. Make a user and an empty database for it [first](docs/administration.md#on-your-own-postgresql-server):", `${serverOptions()} -e NH_DATABASE_TLS=off`); return text.replace("NH_DATABASE_HOST=postgres.lan", `NH_DATABASE_HOST=${host}`); }
const ada = await startServer(command);
const desk = await addRunner(ada);
const w = await workspace(ada, desk.id); let r = await run(ada, w.conversation, "echo one > one.txt; npm --version"); say(r.ok && r.detail.on === desk.name, "a command runs on the runner", r);
const { id } = await ada.confirmed("connectors.save", { name: "Everything", scope: "personal", transport: { type: "program", command: "npx", args: ["-y", "@modelcontextprotocol/server-everything"], environment: {}, secretEnvironment: [] } } as any) as any;
const see = async (c = ada) => (await c.call("connectors.list", {}) as any[]).find((e) => e.id === id);
await ada.confirmed("connectors.enable", { id, enabled: true }); await ada.call("connectors.runOn", { id, device: desk.id }); await ada.confirmed("connectors.consent", { id, consent: (await see()).consent } as any); await until("ready", async () => (await see()).state === "ready", 180_000, see); say(copies() === 2, "a copy and a program lie there");

must("docker stop -t 30 newharness"); say(sh("docker ps --format '{{.Names}}'").out.split("\n").every((n) => n !== "newharness"), "the server is stopped");
// The command that ends every session of a person, run beside the server.
const database = `-v beside:/run/newharness -e NH_DATABASE=external -e NH_DATABASE_HOST=${host} -e NH_DATABASE_PORT=5432 -e NH_DATABASE_NAME=newharness -e NH_DATABASE_USER=newharness -e NH_DATABASE_PASSWORD=choose-a-password -e NH_DATABASE_TLS=off --user 10001:10001`;
// The command reaches the database through a network helper, as in the two containers of the Compose file, of which only the server is stopped.
must(`docker run -d --name helper -e NH_ROLE=network ${database} newharness-server`); await sleep(3000);
const reset = sh(`docker run --rm --volumes-from newharness ${database} --entrypoint node newharness-server apps/server/src/reset-password.ts ada --remove-second-factor`); must("docker rm -f helper");
say(reset.ok && /every session was ended/.test(reset.output), "the runner is removed while the server is off", reset.output);
must("docker start newharness"); await answers();
await until("the runner is told", () => /does not belong to the server any more/.test(logs("newharness-runner")), 60_000, () => logs("newharness-runner")); note("the log of the runner ends:", logs("newharness-runner").trim().split("\n").slice(-3));
const back = person(); await back.signIn("signin", { username: "ada", password: back.password }); await back.connect();
say((await back.call("devices.list", {})).length === 0, "the list is empty");
const now = (await back.call("workspaces.list", {}) as any[]).find((e) => e.id === w.id); say(now.commandsOn === null, "the workspace is back on the server", now);
r = await run(back, w.conversation, "cat one.txt"); say(r.ok && r.detail.engine === "built-in" && /one/.test(r.text), "its commands run here, on what the runner had brought back", r);
const c = await see(back); note("the MCP server:", [c.runsOn, c.state, c.consent]); say(c.runsOn === "server" && ["needs-consent", "off"].includes(c.state) && !c.consent.startsWith("It runs on"), "the MCP server belongs on the server and asks before it starts", c);
await sleep(3000); say(processes().length === 0, "its program there has ended", processes()); say(copies() === 2, "the copies stay there, as the guide says", copies()); say(sh("docker inspect -f '{{.State.Running}} {{.RestartCount}}' newharness-runner").out === "true 0", "the runner stays and does not try again and again", sh("docker inspect -f '{{.State.Running}} {{.RestartCount}}' newharness-runner").out);
end(0);
