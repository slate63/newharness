import { randomBytes } from "node:crypto";
import type { Check, CheckResult, LineSettings } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { lastOf, readable } from "../online/characters.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { enginesOf } from "../workspace/engines/engines.ts";
import { inWorkspace } from "../workspace/in-workspace.ts";
import { pathFor } from "./patterns.ts";
import { largestReport, readReport, type TestReport } from "./report.ts";

/** Runs checks and tests in a workspace, without any host. Both throw when they cannot run now, and when `signal` ends them: that says nothing about the code. */
export interface Judge {
  /** Whether the commands of this workspace run where checks can. */
  offered(space: UserSpace, workspaceId: string): { ok: true } | { ok: false; reason: string };
  check(space: UserSpace, workspaceId: string, check: Check, signal: AbortSignal): Promise<CheckResult>;
  /** `file` null: all tests. Without a report that can be read, `report` is null and the result is not ok. */
  test(space: UserSpace, workspaceId: string, tests: LineSettings["tests"], file: string | null, signal: AbortSignal): Promise<{ result: CheckResult; report: TestReport | null }>;
}

const mostOutput = 16_000;
/** So much longer than its own time a command gets, so that one that was cut off still says what it had printed. */
const graceMs = 15_000;
const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** The end of what the command prints comes first, then its report between two marks. The names of the files are arguments, so that nothing in them is a command. */
export function scriptOf(command: string, file: string, seconds: number, mark: string): string {
  // Quotes that a person put around a mark go with it. They would end those that belong there.
  const filled = command.replace(/(["']?)\{(file|report)\}\1/g, (_whole, _quotes, name) => (name === "file" ? '"$1"' : '"$2"'));
  return [
    // The shell would name the whole command when it has to be ended hard. What the command itself says goes to its own file.
    "exec 2>/dev/null",
    `d=$(mktemp -d); timeout -k 5 ${seconds} bash -c ${quote(filled)} check ${quote(pathFor(command, file))} "$d/report.xml" > "$d/out" 2>&1; code=$?`,
    `tail -c ${mostOutput} "$d/out"; printf '\\n%s\\n' ${mark}; head -c ${largestReport + 1} "$d/report.xml"; printf '\\n%s\\n' ${mark}; rm -rf "$d"; exit $code`,
  ].join("\n");
}
/** The sandbox can add a note of its own after the last mark. Without both marks there is no report. */
function partsOf(all: string, mark: string): { output: string; xml: string } {
  const line = `\n${mark}\n`, end = all.lastIndexOf(line), start = end < line.length ? -1 : all.lastIndexOf(line, end - line.length);
  return start < 0 ? { output: end < 0 ? all : all.slice(0, end), xml: "" } : { output: all.slice(0, start), xml: all.slice(start + line.length, end) };
}

/** Why the marks of a command cannot be filled in where they stand, or undefined. By itself in quotes a mark is fine. */
export function marksProblem(command: string): string | undefined {
  // Read as the shell reads it: what follows a backslash, and whole texts in quotes.
  const parts = command.match(/\\[^]|'[^']*'|"(?:\\[^]|[^"\\])*"/g) ?? [];
  const isWrong = parts.some((part) => /^["'].*\{(?:file|report)\}/s.test(part) && !/^.\{(?:file|report)\}.$/.test(part));
  return isWrong ? "Write {file} and {report} outside of quotes, as in --out={report}: inside a longer text in quotes they do not work." : undefined;
}

export function judgeOf(services: Services): Judge {
  const offered: Judge["offered"] = (space, workspaceId) => {
    // Fails for one that is not this person's.
    const kind = services.workspaceManager.kind(space, workspaceId);
    const { engine, device } = enginesOf(services).status(space, { kind: "agent", workspaceId });
    if (kind === "held" || device) return { ok: false, reason: "Lines do not work with commands on another computer yet." };
    return engine === "sandbox" ? { ok: true } : { ok: false, reason: "Checks need the command sandbox of this server." };
  };
  const run = async (space: UserSpace, workspaceId: string, { name, command, minutes }: Check, file: string, signal: AbortSignal): Promise<{ result: CheckResult; xml: string }> => {
    const may = offered(space, workspaceId);
    if (!may.ok) throw new UserError("unavailable", may.reason);
    const mark = randomBytes(16).toString("hex"), longestMs = minutes * 60_000, began = performance.now();
    const { exitCode, output: all, timedOut } = await inWorkspace(services, space, workspaceId, (workspace) =>
      workspace.run(scriptOf(command, file, minutes * 60, mark), { timeoutMs: longestMs + graceMs, signal, network: false, quiet: true }));
    signal.throwIfAborted();
    const ms = performance.now() - began, { output, xml } = partsOf(all, mark);
    // A command can end with these numbers by itself.
    const isCutOff = timedOut || (ms >= longestMs && (exitCode === 124 || exitCode === 137));
    const reason = isCutOff ? `Stopped after ${minutes} minute${minutes === 1 ? "" : "s"}.` : exitCode === 0 ? "" : `Ended ${exitCode === null ? "without an exit code" : `with exit code ${exitCode}`}.`;
    return { result: { name, command, ok: reason === "", exitCode, ms: Math.round(ms), reason, output: lastOf(readable(output), mostOutput) }, xml };
  };
  return {
    offered,
    check: async (space, workspaceId, check, signal) => (await run(space, workspaceId, check, "", signal)).result,
    test: async (space, workspaceId, { all, one, minutes }, file, signal) => {
      const { result, xml } = await run(space, workspaceId, { name: "Tests", command: file === null ? all : one, minutes }, file ?? "", signal);
      const read = await readReport(Buffer.from(xml));
      if (read.ok) return { result, report: read.report };
      return { result: { ...result, ok: false, reason: [result.reason, read.problem].filter(Boolean).join(" ") }, report: null };
    },
  };
}
