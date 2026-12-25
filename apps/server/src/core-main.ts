import { type CoreConfig, DatabaseError, type RunningCore, startCore } from "@newharness/core";

const settings = JSON.parse(process.env.NH_CORE_CONFIG ?? "{}") as Omit<CoreConfig, "log">;
delete process.env.NH_CORE_CONFIG;
let core: RunningCore;
try { core = await startCore({ ...settings, log: (line) => console.log(line) }); } catch (error) {
  if (!(error instanceof DatabaseError)) throw error;
  console.error(`The server will not start: ${error.message}`);
  process.exit(78);
}
// Work that nobody waits for can meet a database that is away. It is lost, and everything else goes on.
const spared = (error: unknown) => {
  if (error instanceof DatabaseError && error.code === "unreachable") { console.error(`The database is away: ${error.stack?.split("\n")[2]?.trim() ?? ""}`); return; }
  console.error(error);
  process.exit(1);
};
process.on("uncaughtException", spared);
process.on("unhandledRejection", spared);
let closing = false;
const close = () => {
  if (closing) return;
  closing = true;
  setTimeout(() => process.exit(1), 9000).unref();
  void core.close().then(() => process.exit(0));
};
process.on("SIGTERM", close);
process.on("SIGINT", close);
// TEMPORARY: carries out one call on a computer that was added, for whoever can write into the data folder.
{
  const { existsSync, readFileSync, renameSync, writeFileSync } = await import("node:fs");
  const { devicesOf } = await import("../../../packages/core/src/devices/devices.ts");
  const place = "/data/proof-in.json";
  setInterval(() => {
    if (!existsSync(place)) return;
    renameSync(place, "/data/proof-taken.json");
    const { userId, deviceId, folderId, command, cancelAfter, more } = JSON.parse(readFileSync("/data/proof-taken.json", "utf8"));
    const shown: string[] = [];
    const answer = (value: object) => { writeFileSync("/data/proof-tmp.json", JSON.stringify({ ...value, shown: shown.join("").slice(0, 1000) })); renameSync("/data/proof-tmp.json", "/data/proof-out.json"); };
    const device = devicesOf(core.services).usable(userId, deviceId);
    if (!device) { answer({ problem: "not usable" }); return; }
    device.call(folderId, userId, { do: "run", command, environment: {}, timeoutMs: 60_000, hosts: [], files: null, ...more }, { mode: "auto-run", onOutput: (text) => shown.push(text), ...(cancelAfter ? { signal: AbortSignal.timeout(cancelAfter) } : {}) })
      .then((value) => answer({ value: { ...value, output: value.output.slice(0, 1000), length: value.output.length } }), (error) => answer({ problem: error.problem ?? error.name, message: error.message }));
  }, 100);
}
