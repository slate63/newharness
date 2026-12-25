/* oxlint-disable typescript/no-explicit-any */
/** TEMPORARY. The image as a server and the image as a runner, together. */
import { execFileSync, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { TestClient } from "../fixtures/client.ts";
const docker = (...a: string[]) => execFileSync("docker", a, { encoding: "utf8" });
const sh = (command: string) => spawnSync("bash", ["-c", command], { encoding: "utf8" });
const logs = (name: string) => { const r = sh(`docker logs ${name}`); return r.stdout + r.stderr; };
const end = (code: number): never => { for (const name of ["newharness", "newharness-runner", "second"]) console.log(`--- log of ${name}\n${logs(name)}`); process.exit(code); };
const say = (ok: unknown, what: string, more: unknown = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`, ok ? "" : more); if (!ok) end(1); };
const until = async <T>(what: string, get: () => T | Promise<T>, ms = 60_000): Promise<NonNullable<T>> => { const over = Date.now() + ms; for (;;) { const v = await get(); if (v) return v as NonNullable<T>; if (Date.now() > over) { console.log(`FAIL never: ${what}`); end(1); } await sleep(200); } };
const host = sh("hostname -I").stdout.split(" ")[0] as string;
docker("run", "-d", "--name", "newharness", "-p", "8080:8080", "-v", "nd:/data", "-v", "ndb:/database", "-v", "nw:/workspaces", "-e", "NH_DATABASE=internal", "-e", "NH_RUNNER_IMAGE=newharness-server", "newharness-server");
const code = await until("setup code", () => /Setup code: (\S+)/.exec(logs("newharness"))?.[1]);
const client = new TestClient(8080, `http://${host}:8080`, `${host}:8080`);
await until("the server answers", async () => { try { return (await client.http("GET", "/api/session")).status === 200; } catch { return false; } });
const signed = await client.signIn("setup", { code, username: "ada", password: client.password }); say(signed.status === 200, "an administrator signs in by the address in the network", signed);
await client.connect(); const { user } = await client.call("server.info", {}) as any;
const list = () => client.call("devices.list", {});
const pair = await client.confirmed("devices.pair", { kind: "runner" }); say(pair.address === `http://${host}:8080`, "devices.pair gives a command", pair.address);
const plain = pair.command.replace(pair.text, "<text>"); console.log(`the command: ${plain}`);
const clean = () => { sh("docker rm -f newharness-runner; docker volume rm newharness-runner"); };
/** Starts it and says whether it got as far as the server. */
const starts = async (command: string): Promise<boolean> => { sh(command); await sleep(5000); const text = logs("newharness-runner"); const isUp = /Connected to/.test(text); console.log(`  ${isUp ? "connects" : `does not: ${text.trim().split("\n").at(-1)}`}`); return isUp; };
const with_ = (command: string, options: string) => command.replace("docker run -d", `docker run -d ${options}`);
const seccomp = pair.command.replace("--cap-add SYS_ADMIN", "--security-opt seccomp=unconfined");
console.log("== which options the image needs. None of the ones that fail uses the text up.");
console.log("exactly as given, on this host with AppArmor"); const asGiven = await starts(pair.command); clean();
console.log("as given, with apparmor=newharness"); if (!asGiven) { await starts(with_(pair.command, "--security-opt apparmor=newharness")); clean(); }
const show = (what: string, command: string) => { const r = sh(command); console.log(`# ${what}: ${(r.stdout + r.stderr).trim().split("\n").slice(-4).join(" | ").slice(0, 700)} [${r.status}]`); };
show("kernel", "uname -r; docker version -f '{{.Server.Version}}'; sysctl kernel.apparmor_restrict_unprivileged_userns kernel.apparmor_restrict_unprivileged_unconfined kernel.unprivileged_userns_clone user.max_user_namespaces");
show("profiles for bwrap and namespaces", "sudo aa-status 2>/dev/null | grep -E 'bwrap|userns|newharness|docker'");
for (const value of [1, 0]) {
  show(`set to ${value}`, `sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=${value}`);
  for (const armor of ["unconfined", "newharness"]) for (const rights of ["--security-opt seccomp=unconfined", "--security-opt seccomp=apps/server/security/seccomp.json", "--cap-add SYS_ADMIN", "--cap-add SYS_ADMIN --security-opt seccomp=unconfined", "--cap-add SYS_ADMIN --security-opt seccomp=apps/server/security/seccomp.json"]) {
    const base = `docker run --rm --security-opt apparmor=${armor} ${rights}`;
    show(`${value} ${armor} ${rights}: namespace as 10001`, `${base} -u 10001 --entrypoint unshare newharness-server -U true`);
    show(`${value} ${armor} ${rights}: bwrap as 10001`, `${base} -u 10001 --entrypoint bwrap newharness-server --unshare-all --ro-bind / / --proc /proc true`);
        show(`${value} ${armor} ${rights}: the runner's own check`, `docker rm -f probe >/dev/null 2>&1; docker run -d --name probe --security-opt apparmor=${armor} ${rights} -e NH_ROLE=runner -e NH_JOIN=${pair.text} --network none newharness-server >/dev/null; sleep 4; docker logs probe 2>&1 | tail -2; docker rm -fv probe >/dev/null`);
  }
}
show("denied", "sudo dmesg | grep -i 'apparmor=\"DENIED\"' | tail -4");
sh("sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=1"); clean();
console.log("seccomp=unconfined in place of SYS_ADMIN, with apparmor=newharness"); say(await starts(with_(seccomp, "--security-opt apparmor=newharness")), "that one joins");
const [device] = await until("online", async () => { const l = await list(); return l[0]?.online ? l : undefined; }) as any;
const words = /The words of this runner are: ([a-z ]+)\./.exec(logs("newharness-runner"))?.[1];
say(device.online && device.mine && device.kind === "runner" && device.problem === "", "devices.list shows it online", device); say(words && device.keyWords === words, `with the six words of its log: ${words}`, device.keyWords); say(device.abilities.join() === "commands", "and with what it can do", device);
sh(with_(seccomp, "--security-opt apparmor=newharness").replaceAll("newharness-runner", "second")); await until("refused", () => /used up or older|refused|removed/.test(logs("second")), 30_000);
await sleep(3000); console.log(logs("second")); say((await list()).length === 1, "the same text on a second computer is refused"); say(docker("inspect", "-f", "{{.State.Running}} {{.RestartCount}}", "second").trim() === "true 0", "and that one idles");
const call = async (command: string, extra: object = {}): Promise<any> => { spawnSync("docker", ["exec", "-i", "-u", "10001", "newharness", "sh", "-c", "rm -f /data/proof-out.json; cat > /data/proof-new && mv /data/proof-new /data/proof-in.json"], { input: JSON.stringify({ userId: user.id, deviceId: device.id, folderId: "folder-1", command, ...extra }) }); return JSON.parse(await until(`an answer to ${command}`, () => sh("docker exec newharness cat /data/proof-out.json").stdout)); };
let r = await call("echo hello from the sandbox > a.txt; cat a.txt; id -u; ls /data 2>&1"); say(r.value?.output.startsWith("hello from the sandbox\n") && /cannot access '\/data'/.test(r.value.output) && r.shown.includes("hello"), "a call by usable() runs in the runner's sandbox and gives its output", r);
r = await call("cat a.txt; exit 3"); say(r.value?.exitCode === 3 && r.value.output === "hello from the sandbox\n", "the folder and the exit code are right", r);
r = await call("cat a.txt", { folderId: "folder-2" }); say(r.value?.exitCode === 1, "another folder does not have the file", r);
r = await call("python3 -c 'print(\"é\" * 300000)'"); say(r.value?.length === 200_000 && typeof r.value.stream === "number", "a long output comes cut, with a stream for the rest", { ...r, shown: "" });
r = await call("sleep 100", { cancelAfter: 1500 }); await sleep(1500); say(r.problem === "TimeoutError" && !/sleep 100/.test(docker("top", "newharness-runner")), "a call that is given up ends there too", r);
r = await call("echo after"); say(r.value?.output === "after\n", "and the next one runs", r);
docker("network", "disconnect", "bridge", "newharness-runner"); await sleep(1000); docker("network", "connect", "bridge", "newharness-runner"); r = await call("echo over; sleep 1"); say(r.value?.output === "over\n", "a short break of the network is got over", r);
client.close(); docker("restart", "newharness"); await until("the server is back", async () => { try { return (await client.http("GET", "/api/session")).status === 200; } catch { return false; } }); await client.connect();
const from = Date.now(); await until("online again", async () => (await list())[0]?.online, 45_000); say((await list()).length === 1, `after a restart of the server the runner comes back, ${Math.round((Date.now() - from) / 1000)} s after the server answers`);
r = await call("cat a.txt"); say(r.value?.output === "hello from the sandbox\n", "and works, with its files", r);
docker("restart", "newharness-runner"); await sleep(1000); await until("online again", async () => (await list())[0]?.online, 45_000); r = await call("cat a.txt"); say(r.value?.output === "hello from the sandbox\n", "also after the runner restarted, with the used text still in its command", r);
await client.call("devices.remove", { id: device.id }); await until("told", () => /removed|does not belong/.test(logs("newharness-runner")), 20_000); const tail = logs("newharness-runner"); await sleep(40_000);
say(logs("newharness-runner") === tail && (await list()).length === 0, "after devices.remove it stops, and tries no more in 40 s"); r = await call("echo no"); say(r.problem === "not usable", "and cannot be used", r);
docker("restart", "newharness-runner"); await sleep(8000); say((await list()).length === 0, "a restart does not bring it back"); say(docker("exec", "newharness-runner", "ls", "/data/runner").includes("servers"), "its copies are still there");
end(0);
