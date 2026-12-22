import { globSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { builtInEngine, type ModelRef } from "@newharness/protocol";
import type { Connections } from "../models/connections.ts";
import { DatabaseError } from "../storage/database.ts";
import { now, sha256 } from "../storage/ids.ts";
import type { UserSpaces } from "../users/space.ts";

/**
 * Earlier versions ran a model engine of their own. Its connection, the choices that name it and its working files are cleared away at every
 * start, so a restored backup is put right too. Conversations keep their history, and go on with the server's default model.
 */
export function removeBuiltInEngine(options: { dataDir: string; runDir: string; connections: Connections; spaces: UserSpaces; userIds: string[]; log: (line: string) => void }): void {
  const { dataDir, runDir, connections, spaces, userIds, log } = options;
  connections.removeEngine();
  for (const id of userIds) {
    // One person whose data cannot be opened does not keep the server from starting.
    try {
      const { db } = spaces.get(id);
      connections.removeEngine(id);
      for (const row of db.all("SELECT id, body FROM schedules")) {
        const body = JSON.parse(String(row.body)) as { model: ModelRef | null };
        // Without a model of its own, a schedule uses the default.
        if (body.model?.connectionId !== builtInEngine) continue;
        const text = JSON.stringify({ ...body, model: null });
        db.run("UPDATE schedules SET version = version + 1, hash = ?, updated_at = ?, body = ? WHERE id = ?", sha256(text), now(), text, String(row.id));
      }
    } catch (error) {
      if (error instanceof DatabaseError && error.code === "unreachable") throw error;
      log(`Upgrade of account ${id}: ${String(error)}`);
    }
  }
  // What the engine had read of conversations, and the folder it worked in, unless this server's own sockets were put there.
  const states = globSync("users/*/conversations/*/*.prompt-state", { cwd: dataDir });
  for (const name of [...states, ...(resolve(runDir) === resolve(dataDir, "run") ? [] : ["run"])]) {
    try { rmSync(join(dataDir, name), { recursive: name === "run", force: true }); } catch (error) { log(`Upgrade: ${String(error)}`); }
  }
}
