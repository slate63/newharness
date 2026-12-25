/* oxlint-disable typescript/no-explicit-any */
/** TEMPORARY. A runner from joining to removing, with all that goes over the wire recorded. */
import { addRunner, copies, devices, end, guideBlock, host, inNewFolder, isOnline, loadProfile, logs, must, nextImage, note, onRunner, person, answers, run, say, sh, sleep, startServer, until, withProfile, workspace } from "./lib.ts";
void addRunner;
const word = "zanzibarquokka";
must("docker build -q -t nh-tcpdump -f tests/container/tcpdump.Dockerfile tests/container");
// From outside: a container of its own on the machine's network, which sees Docker's bridge.
must("mkdir -p /tmp/seen && docker run -d --name capture --network host -v /tmp/seen:/seen nh-tcpdump -i docker0 -U -s 0 -w /seen/all.pcap");
let ada = await startServer();
const { command } = await ada.confirmed("devices.pair", { kind: "runner" }) as any; say(!command.includes("--add-host"), "for an ordinary address the command names no machine", command);
note("the dialog shows:", command.replace(/NH_JOIN=\S+/, "NH_JOIN=<text>"));

// Exactly as shown, on a host with AppArmor and without the step more.
let started = inNewFolder(command); say(started.ok, "the command starts a container", started.output);
await until("the reason in the log", () => /This computer cannot confine commands: /.test(logs("newharness-runner")), 30_000, () => logs("newharness-runner"));
note("without the profile the log says:", logs("newharness-runner").split("\n").find((l) => l.includes("cannot confine")));
say((await devices(ada)).length === 0, "and it does not connect");
must("docker rm -f newharness-runner"); loadProfile();
started = inNewFolder(withProfile(command)); say(started.ok, "the same command with the profile starts", started.output);
const desk = await isOnline(ada); say(true, "and joins with the same text"); note("it is called", desk.name);
await until("its words in the log", () => logs("newharness-runner").includes(desk.keyWords), 10_000, () => logs("newharness-runner")); say(true, "its words stand in its log");
await until("healthy", () => sh("docker inspect -f '{{.State.Health.Status}}' newharness-runner").out === "healthy", 40_000); say(true, "docker calls it healthy");
const inspected = JSON.parse(must("docker inspect newharness-runner"))[0]; say(!inspected.HostConfig.Privileged && !inspected.HostConfig.CapAdd && Object.keys(inspected.NetworkSettings.Ports ?? {}).every((p) => !inspected.NetworkSettings.Ports[p]), "it has no right added and no port opened", inspected.HostConfig);
say(onRunner("cat /proc/net/tcp /proc/net/tcp6 | grep -c \" 0A \"") === "0", "it listens nowhere", onRunner("cat /proc/net/tcp /proc/net/tcp6"));

const w = await workspace(ada, null, {
  "package.json": JSON.stringify({ name: "sums", scripts: { test: "node --test" } }), ".gitignore": "cache/\n",
  "sum.js": `// ${word}\nexports.sum = (a, b) => a + b;\n`, "sum.test.js": `const t = require("node:test"), a = require("node:assert");\nt("${word} adds", () => a.equal(require("./sum.js").sum(1, 2), 3));\n`,
});
let r = await run(ada, w.conversation, "npm --version"); say(!r.ok && r.detail.engine === "built-in", "the server itself has no npm", r); note("", r.text);
await ada.call("workspaces.update", { id: w.id, commandsOn: desk.id });
r = await run(ada, w.conversation, "npm --version"); say(r.ok && /^\d+\.\d+\.\d+$/.test(r.text.trim()) && r.detail.on === desk.name, "npm --version answers on the runner", r); note("", r.text);
const test = async (when: string) => { r = await run(ada, w.conversation, "npm test"); say(r.ok && r.text.includes(`${word} adds`) && /pass 1\b/.test(r.text) && r.detail.exitCode === 0, `${when}: the project's test passes on the runner`, r); };
await test("at first");
r = await run(ada, w.conversation, "mkdir -p cache && echo kept > cache/kept && echo made there > made.txt"); say((await w.file("made.txt")) === "made there\n", "what a command made is on the server", r);

// The server restarts.
must("docker restart -t 30 newharness"); await answers(); const again = person(); again.cookie = ada.cookie; await again.connect(); ada = again;
const s = Date.now(); await isOnline(ada); note(`the runner is back ${Date.now() - s} ms after the server answers`); await test("after a restart of the server");
r = await run(ada, w.conversation, "cat cache/kept"); say(r.text.trim() === "kept", "what git ignores is still there", r);

// The runner stops and starts.
must("docker stop newharness-runner"); await isOnline(ada, false); say(sh("docker inspect -f '{{.State.ExitCode}}' newharness-runner").out === "0", "the runner stops cleanly", sh("docker inspect -f '{{.State.ExitCode}}' newharness-runner").out);
must("docker start newharness-runner"); await isOnline(ada); await test("after the runner was stopped and started");

// A new image, and the volume kept, as the guide says.
nextImage("newharness-server:next");
const words = (await devices(ada))[0].keyWords, before = (await devices(ada))[0].appVersion;
const update = guideBlock("## Update it").replaceAll("newharness-server", "newharness-server:next").replace(/docker pull \S+( &&)?/, "true$1"); note("the guide says:", update);
started = inNewFolder(withProfile(update)); say(started.ok, "the commands for updating run", started.output);
const after = await until("the new version", async () => (await devices(ada)).find((d) => d.online && d.appVersion !== before), 60_000, () => devices(ada));
say(after.id === desk.id && after.keyWords === words && after.appVersion === "0.1.99" && (await devices(ada)).length === 1, `the same runner is back with the new image (${before} -> ${after.appVersion}), without a join text`, after);
await test("after the update"); r = await run(ada, w.conversation, "cat cache/kept"); say(r.text.trim() === "kept", "and its volume was kept", r);

// Removing.
say(copies() === 1, "one copy lies there", copies());
await ada.call("devices.remove", { id: desk.id }); say(copies() === 0, "when it is removed no copy is left", copies());
await until("the log says so", () => /was removed from the server/.test(logs("newharness-runner")), 20_000, () => logs("newharness-runner")); note("its log ends:", logs("newharness-runner").trim().split("\n").slice(-2));
say(!((await ada.call("workspaces.list", {}) as any[]).find((e) => e.id === w.id)).commandsOn, "the workspace is back on the server"); r = await run(ada, w.conversation, "echo here"); say(r.detail.engine === "built-in" && r.text.trim() === "here", "and so are its commands", r);
const gone = sh(guideBlock("To delete all of it")); say(gone.ok && !/newharness-runner/.test(sh("docker ps -a; docker volume ls").out), "the guide's last commands leave nothing", gone.output);
await sleep(1000);

// What went over the wire.
must("docker stop capture"); must("sudo chmod -R a+r /tmp/seen");
const read = (filter: string, options = "") => sh(`docker run --rm -v /tmp/seen:/seen:ro nh-tcpdump -nn -r /seen/all.pcap ${options} '${filter}' 2>/dev/null`).out;
const serverIp = must("docker inspect -f '{{.NetworkSettings.Networks.bridge.IPAddress}}' newharness");
const model = `port 8099`;
const all = [...new Set([...read("tcp[tcpflags] & tcp-syn != 0 and tcp[tcpflags] & tcp-ack == 0").matchAll(/IP (\S+)\.\d+ > (\S+)\.(\d+):/g)].map((m) => `${m[1]} > ${m[2]}:${m[3]}`))]; note("connections begun on the bridge:", all);
// The runner had one address or several: every container but the server and this machine is the runner.
const runners = [...new Set(all.map((c) => c.split(" ")[0] as string))].filter((ip) => ip !== serverIp && ip !== host && !ip.endsWith(".0.1")); note("the server is at", serverIp); note("the runner had", runners);
const theirs = all.filter((c) => runners.includes(c.split(" ")[0] as string)); say(theirs.length > 0 && theirs.every((c) => [`${host}:8080`, `${serverIp}:8080`].includes(c.split(" > ")[1] as string)), "the runner opened connections to the server only", theirs);
const others = read(`(${runners.map((ip) => `host ${ip}`).join(" or ")}) and not host ${host} and not host ${serverIp} and not arp and not icmp6`); say(others === "", "and sent nothing else to anybody", others);
must(`docker run --rm -v /tmp/seen:/seen nh-tcpdump -r /seen/all.pcap -w /seen/runner.pcap '${runners.map((ip) => `host ${ip}`).join(" or ")}' && sudo chmod a+r /tmp/seen/*`);
const count = (file: string, what: string) => Number(sh(`grep -aoF -e '${what}' /tmp/seen/${file} | wc -l`).out); const bytes = Number(sh("stat -c %s /tmp/seen/runner.pcap").out);
say(count("all.pcap", word) > 0, `the word from the file is found in the traffic with the model, so the search works (${count("all.pcap", word)} times)`); void model;
const sought = [word, Buffer.from(word).toString("base64").slice(0, 16), "sum.test.js", "npm test", "cache/kept"];
say(bytes > 20_000 && sought.every((what) => count("runner.pcap", what) === 0), `in the ${bytes} bytes of the runner neither it nor a file name nor a command is found`, sought.map((what) => count("runner.pcap", what)));
end(0);
