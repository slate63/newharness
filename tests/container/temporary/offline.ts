/* oxlint-disable typescript/no-explicit-any */
/** TEMPORARY. Offline mode on a runner in real containers. */
import { addRunner, end, isOnline, must, note, run, say, send, sleep, startServer, view, workspace, result, until } from "./lib.ts";
const ada = await startServer();
const desk = await addRunner(ada);
await ada.confirmed("server.updateSettings", { hostList: ["example.com"] } as any);
const w = await workspace(ada, desk.id, { "a.txt": "a\n" });
await ada.call("workspaces.update", { id: w.id, hosts: ["example.com"] } as any);
const get = 'curl -sS -m 10 -o /dev/null -w "code %{http_code}\\n" https://example.com 2>&1';
const offline = (on: boolean) => ada.confirmed("server.updateSettings", { offline: on } as any);
const reached = (text: string) => /code 200/.test(text);
let r = await run(ada, w.conversation, get); say(r.detail.on === desk.name && reached(r.text), "online: a command on the runner reaches the host it was allowed", r);
await offline(true);
r = await run(ada, w.conversation, get); say(r.detail.on === desk.name && !reached(r.text), "offline: the same command reaches nothing", r); note("", r.text);
say((await isOnline(ada)).id === desk.id, "the runner stays connected and still works");
must("docker restart newharness-runner"); await sleep(3000); await isOnline(ada);
r = await run(ada, w.conversation, get); say(r.detail.on === desk.name && !reached(r.text), "offline still, after the runner started anew", r);
await offline(false);
r = await run(ada, w.conversation, get); say(reached(r.text), "online again: it reaches the host", r);
// One that runs already.
await send(ada, w.conversation, "run", { command: `for i in $(seq 1 20); do ${get}; sleep 1; done`, timeout_seconds: 100 });
await until("it runs", async () => (await view(ada, w.conversation)).conversation.activity !== "idle"); await sleep(6000);
await offline(true); r = await result(ada, w.conversation);
const codes = [...r.text.matchAll(/code (\d+)/g)].map((m: any) => m[1]); note("codes", codes);
say(codes[0] === "200" && codes.at(-1) !== "200" && codes.lastIndexOf("200") < codes.findIndex((c: string) => c !== "200"), "a command that runs already loses its way out at once", r);
const log = await ada.call("privacy.log", {} as any) as any[];
say(log.some((e) => e.host === "example.com" && !e.allowed && /offline switch/.test(e.reason)), "the connection log says why", log.slice(0, 5));
end(0);
