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
// TEMPORARY: calls one tool, for whoever can write into the data folder.
{
  const { readdirSync, readFileSync, renameSync, writeFileSync } = await import("node:fs");
  setInterval(() => {
    for (const name of readdirSync("/data").filter((each) => each.startsWith("proof-in-"))) {
      const { userId, id, name: tool, args } = JSON.parse(readFileSync(`/data/${name}`, "utf8"));
      renameSync(`/data/${name}`, `/data/${name.replace("-in-", "-taken-")}`);
      const answer = (value: object) => { const text = JSON.stringify(value); writeFileSync("/data/proof-tmp", text); renameSync("/data/proof-tmp", `/data/${name.replace("-in-", "-out-")}`); };
      const { connectors } = core.services;
      const found = connectors.readyNow(userId).find((each) => each.connectorId === id && each.tool.name === tool);
      if (!found) { answer({ problem: "no such tool" }); continue; }
      connectors.call(userId, found, args, async () => { throw new Error("asked"); }, AbortSignal.timeout(150_000), {} as never).then((result) => {
        const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
        answer({ length: text.length, text: text.slice(0, 5000) });
      }, (error) => answer({ problem: String(error.message) }));
    }
  }, 100);
}
