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
