/* oxlint-disable typescript/no-explicit-any */
/** TEMPORARY. A runner on the server's own machine, added from a page that was opened as host.docker.internal. The command names it to Docker. */
import { TestClient } from "../../fixtures/client.ts";
import { devices, end, guideBlock, inNewFolder, isOnline, loadProfile, logs, must, note, run, say, sh, startServer, withProfile, workspace } from "./lib.ts";
const first = await startServer();
const name = "host.docker.internal:8080", ada = new TestClient(8080, `http://${name}`, name); await ada.signIn("signin", { username: "ada", password: first.password }); await ada.connect();
const { command, address } = await ada.confirmed("devices.pair", { kind: "runner" }) as any; say(address === `http://${name}`, "the page offers that name", address); say(command.includes(" --add-host host.docker.internal:host-gateway "), "and its command tells Docker", command);
loadProfile(); let started = inNewFolder(withProfile(command)); say(started.ok, "its command starts a container", started.output); const desk = await isOnline(ada); say(true, "and the runner joins"); note("its log:", logs("newharness-runner").trim().split("\n"));
const hosts = () => must("docker exec newharness-runner cat /etc/hosts").split("\n").filter((l) => /docker/.test(l)); say(hosts().length === 1, "the name stands in its list once", hosts());
const w = await workspace(ada, desk.id); let r = await run(ada, w.conversation, "npm --version"); say(r.ok && r.detail.on === desk.name, "a command runs there", r);
must("docker stop newharness-runner"); await isOnline(ada, false, desk.id); must("docker start newharness-runner"); await isOnline(ada, true, desk.id); r = await run(ada, w.conversation, "npm --version"); say(r.ok && r.detail.on === desk.name, "also after the runner was stopped and started", r); note("the list:", hosts());
started = inNewFolder(withProfile(guideBlock("## Update it").replace(/docker pull \S+( &&)?/, "true$1").replace("docker run -d", "docker run -d --add-host host.docker.internal:host-gateway"))); say(started.ok && !/NH_JOIN/.test(sh("docker inspect newharness-runner").out), "a new container starts without a join text", started.output);
await isOnline(ada, true, desk.id); r = await run(ada, w.conversation, "npm --version"); say(r.ok && r.detail.on === desk.name && (await devices(ada)).length === 1, "and finds the server by the name it kept", r); end(0);
