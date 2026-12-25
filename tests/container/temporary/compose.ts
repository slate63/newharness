/* oxlint-disable typescript/no-explicit-any */
/** TEMPORARY. The runner by its Compose file, as docs/administration.md says. */
import { devices, end, isOnline, logs, must, note, run, say, sh, startServer, until, workspace } from "./lib.ts";
import { readFileSync } from "node:fs";
const ada = await startServer();
const section = readFileSync("docs/administration.md", "utf8").split("\n### A runner with Compose\n")[1]?.split(/\n##+ /)[0] ?? ""; const blocks = [...section.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1] as string); say(blocks.length === 3, "the documents give the commands to start, update and remove", section);
// "Copy apps/server/compose.runner.yaml and apps/server/security to that computer."
must("mkdir -p /tmp/pc && cp -r apps/server/compose.runner.yaml apps/server/security /tmp/pc/ && sudo install -m 644 /tmp/pc/security/newharness.apparmor /etc/apparmor.d/newharness && sudo apparmor_parser -r /etc/apparmor.d/newharness && sed -i 's/# - apparmor:newharness/- apparmor:newharness/' /tmp/pc/compose.runner.yaml");
const { text } = await ada.confirmed("devices.pair", { kind: "runner" }) as any;
const there = (block: string) => sh(`cd /tmp/pc && ${block.replaceAll("ghcr.io/slate63/newharness-server:edge", "newharness-server").replace("<text>", text)}`);
let r: any = there(blocks[0] as string); say(r.ok, "it starts", r.output);
const desk = await isOnline(ada) as any; say(true, "and joins"); note("it is called", desk.name);
const name = must("docker ps --filter label=com.docker.compose.project=newharness-runner --format '{{.Names}}'"); const i = JSON.parse(must(`docker inspect ${name}`))[0]; say(i.HostConfig.ReadonlyRootfs && i.HostConfig.CapDrop?.includes("ALL") && !i.HostConfig.CapAdd && !i.HostConfig.Privileged, "read-only and without any right", i.HostConfig);
const w = await workspace(ada, desk.id, { "package.json": JSON.stringify({ scripts: { test: "node --test" } }), "a.test.js": "require('node:test')('adds', () => {});\n", ".gitignore": "cache/\n" });
r = await run(ada, w.conversation, "npm --version && npm test && mkdir cache && echo kept > cache/kept"); say(r.ok && /pass 1/.test(r.text) && r.detail.on === desk.name, "npm and the project's test work there", r);
must("docker compose -p newharness-runner restart"); await until("back", async () => (await devices(ada))[0].online); r = await run(ada, w.conversation, "cat cache/kept"); say(r.text.trim() === "kept", "also after a restart", r);
must(`printf 'FROM newharness-server\\nRUN sed -i "s/\\"version\\": *\\"[^\\"]*\\"/\\"version\\":\\"0.1.99\\"/" /app/apps/server/package.json\\n' | docker build -q -t newharness-server -`);
r = there((blocks[1] as string).replace(/docker compose \S+ \S+ pull/, "true").replace(/^.*\bpull$/m, "true")); say(r.ok, "the commands for updating run, without a join text", r.output);
const after = await until("the new version", async () => (await devices(ada)).find((d) => d.online && d.appVersion === "0.1.99"), 60_000, () => devices(ada)); say(after.id === desk.id, "the same runner is back with the new image", after);
r = await run(ada, w.conversation, "cat cache/kept"); say(r.text.trim() === "kept", "with its volume", r);
await ada.call("devices.remove", { id: desk.id }); await until("the log says so", () => /does not belong/.test(logs(name)), 20_000, () => logs(name)); r = there(blocks[2] as string); say(r.ok && !/newharness-runner/.test(sh("docker ps -a; docker volume ls").out), "and is removed without a trace", r.output);
end(0);
