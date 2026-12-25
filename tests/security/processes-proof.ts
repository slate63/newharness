// TEMPORARY. Is taken out again.
import { readdirSync, readFileSync } from "node:fs";

export function processes(): string[] {
  return readdirSync("/proc").filter((name) => /^\d+$/.test(name)).flatMap((pid) => { try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8"), [state, ppid, pgrp, sid] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const wchan = (() => { try { return readFileSync(`/proc/${pid}/wchan`, "utf8"); } catch { return "?"; } })();
    return [`${pid} ${stat.slice(stat.indexOf("("), stat.lastIndexOf(")") + 1)} state=${state} parent=${ppid} group=${pgrp} session=${sid} in=${wchan} ${readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").slice(-4).join(" ").slice(0, 60)}`];
  } catch { return []; } });
}
