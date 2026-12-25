import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { hostname } from "node:os";
import { join, resolve } from "node:path";
import { nextPairing } from "@newharness/holder/pairing";
import { splitAuthority } from "@newharness/nethelper";
import { readJoinText } from "@newharness/protocol/holder";

export type RunnerConfig = {
  dataDir: string;
  helper: { runDir: string; runner: { address: string; allowedPrivate: string[] } };
  holder: { runDir: string; folder: string; name: string; join?: string; version: string };
};

/** `host` or `host:port`, as an entry in the rules for ways out. Undefined when it is neither. */
function readHost(entry: string): string | undefined {
  if (isIP(entry)) return entry;
  const host = splitAuthority(entry)?.host ?? entry;
  return isIP(host) || /^[a-z0-9_]([a-z0-9_.-]*[a-z0-9_])?$/i.test(host) ? entry.toLowerCase() : undefined;
}

/** Reads the environment of an image that is started as a runner. */
export function readRunnerConfig(env: NodeJS.ProcessEnv): { ok: true; config: RunnerConfig } | { ok: false; reason: string } {
  const value = (name: string) => env[name]?.trim() || undefined;
  const text = value("NH_JOIN");
  const joinText = text === undefined ? undefined : readJoinText(text);
  if (text !== undefined && joinText?.kind !== "runner") return { ok: false, reason: "NH_JOIN is not a join text. Copy the whole command from Settings, Computers." };
  const allowedPrivate: string[] = [];
  for (const entry of (value("NH_RUNNER_PRIVATE") ?? "").split(",").map((each) => each.trim()).filter(Boolean)) {
    const host = readHost(entry);
    if (host === undefined) return { ok: false, reason: `"${entry}" in NH_RUNNER_PRIVATE is no host. Write each as nas.lan or nas.lan:5432, separated by commas.` };
    allowedPrivate.push(host);
  }
  const dataDir = value("NH_DATA_DIR") ?? "/data", runDir = value("NH_RUN_DIR") ?? "/run/newharness";
  const folder = join(dataDir, "runner");
  let next: ReturnType<typeof nextPairing>;
  try { next = nextPairing(folder, joinText); } catch (error) {
    return { ok: false, reason: `${join(folder, "identity.json")} cannot be read (${(error as NodeJS.ErrnoException).code ?? "it is damaged"}). Delete it, and add this runner again in Settings, Computers.` };
  }
  if (!next) return { ok: false, reason: "it was not added to a server yet. On your server open Settings, Computers, choose \"Add a runner\", and start it with the whole command shown there." };
  const { version } = JSON.parse(readFileSync(resolve(import.meta.dirname, "../package.json"), "utf8")) as { version: string };
  return {
    ok: true,
    config: {
      dataDir,
      helper: { runDir, runner: { address: "join" in next ? next.join.address : next.known.address, allowedPrivate } },
      holder: { runDir, folder, name: (value("NH_RUNNER_NAME") ?? hostname()).slice(0, 60), ...(text === undefined ? {} : { join: text }), version },
    },
  };
}
