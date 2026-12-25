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
// TEMPORARY: runs one command of a conversation, for whoever can write into the data folder.
{
  const { existsSync, readFileSync, renameSync, writeFileSync } = await import("node:fs");
  const place = "/data/proof-in.json";
  setInterval(() => {
    if (!existsSync(place)) return;
    renameSync(place, "/data/proof-taken.json");
    const { userId, conversationId, command, background, more } = JSON.parse(readFileSync("/data/proof-taken.json", "utf8"));
    const answer = (value: object) => { writeFileSync("/data/proof-tmp.json", JSON.stringify(value)); renameSync("/data/proof-tmp.json", "/data/proof-out.json"); };
    const space = core.services.spaces.get(userId), workspace = core.services.workspaces.for(space, space.conversation(conversationId));
    const began = Date.now();
    const work: Promise<object> = background ? Promise.resolve(workspace.runInBackground?.(command) ?? {}) : workspace.run(command, { signal: AbortSignal.timeout(60_000), ...more });
    work.then((value) => answer({ engine: workspace.commands.engine, ms: Date.now() - began, ...value }), (error) => answer({ problem: String(error.message) }));
  }, 100);
}
