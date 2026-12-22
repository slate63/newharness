/** Milestone 1 acceptance, against the sample Compose file. Usage: node tests/container/milestone-1.ts <model address as the container sees it> */
import { spawn, spawnSync } from "node:child_process";
import { Stack } from "./stack.ts";
import { TestClient } from "../fixtures/client.ts";

const address = process.argv[2] ?? "http://host.docker.internal:18080";
const stack = new Stack("nhaccept", 8092, { NH_MODEL_ADDRESS: address });
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? `  [${detail}]` : ""}`); if (!ok) failures++; };

stack.remove();
stack.up();
await stack.ready();
// Everything the helper's container sends or receives, for the whole test.
stack.docker("build", "-q", "-t", "nh-tcpdump", "-f", "../../tests/container/tcpdump.Dockerfile", "../../tests/container");
// One left by a run that broke off would keep the name.
spawnSync("docker", ["rm", "-f", "nh-capture"], { stdio: "ignore" });
const capture = spawn("docker", ["run", "--rm", "--name", "nh-capture", "--net", `container:${stack.container("network")}`, "nh-tcpdump", "-nn", "-l", "-i", "any", "ip or ip6"], { stdio: ["ignore", "pipe", "ignore"] });
let packets = "";
capture.stdout.on("data", (chunk: Buffer) => { packets += chunk.toString(); });
await new Promise((r) => setTimeout(r, 1500));

const client = new TestClient(stack.port);
const state = await client.signIn("setup", { code: stack.setupCode(), username: "ada", password: client.password });
check("the administrator is created with the code from the log", state.state === "signed-in", state.problem);
await client.connect();
const { id } = await client.call("conversations.create", { kind: "chat", effort: "off" });
const view = await client.say(id, "Reply with one short sentence about the sea.");
const last = view.events.at(-1);
check("a chat completes through the model connection", last?.kind === "assistant" && last.body.finish === "stop" && last.body.text.length > 5, last?.kind === "assistant" ? last.body.text.slice(0, 80) : "");
check("the sandbox is available", (await client.call("server.info", {})).sandbox.available);
check("the core's container has only loopback", stack.exec("server", "ls /sys/class/net").output.trim().split(/\s+/).join() === "lo", stack.exec("server", "ls /sys/class/net").output.trim());
check("the core cannot reach out", !stack.exec("server", "curl -sm4 https://1.1.1.1").ok);
await new Promise((r) => setTimeout(r, 500));
stack.docker("rm", "-f", "nh-capture");
const gateway = stack.exec("network", "ip route 2>/dev/null | awk '/default/{print $3}'; getent hosts host.docker.internal | awk '{print $1}'").output.trim().split(/\s+/);
const own = stack.exec("network", "hostname -i").output.trim().split(/\s+/);
const modelPort = new URL(address).port;
const stray = packets.split("\n").map((line) => / IP6? (\S+?)\.(\d+) > (\S+?)\.(\d+):/.exec(line)).filter((m) => m !== null)
  .filter(([, from = "", fromPort = "", to = "", toPort = ""]) => {
    const local = [from, to].every((a) => a.startsWith("127.") || a === "::1" || own.includes(a));
    const known = [from, to].some((a) => own.includes(a)) && [fromPort, toPort].some((p) => p === String(stack.port) || p === modelPort);
    return !local && !known;
  });
check("a packet capture shows only the browser and the model connection", packets.length > 0 && stray.length === 0, stray.slice(0, 3).map((m) => m[0].trim()).join(" | ") || `${packets.split("\n").length} packets; gateway ${gateway.join(",")}`);

client.close();
stack.compose("restart");
await stack.ready();
const back = new TestClient(stack.port);
await back.signIn("signin", { username: "ada", password: back.password });
await back.connect();
check("the conversation is still there after a restart", (await back.call("conversations.open", { id })).events.length === view.events.length);
back.close();
if (!process.argv.includes("--keep")) stack.remove();
process.exit(failures ? 1 : 0);
