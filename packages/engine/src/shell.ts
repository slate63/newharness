import type { EngineDone, EngineStart } from "@newharness/protocol/engine";
import { Bash, type BashExecResult, type CommandName, defineCommand, getCommandNames } from "just-bash/browser";
import { AskedFiles } from "./files.ts";
import { AskError, type Asks } from "./wire.ts";

/** What the core runs for the shell, in a process of its own. */
const programs = ["python3", "python", "sqlite3", "tar", "zip", "unzip", "git"];
/** `html-to-markdown` needs the parser of a browser. */
const commands = getCommandNames().filter((name) => name !== "html-to-markdown") as CommandName[];
/** What the shell sets for itself. Anything else a command leaves behind is the person's. */
const ofTheShell = new Set(["IFS", "OSTYPE", "MACHTYPE", "HOSTTYPE", "HOSTNAME", "PWD", "OLDPWD", "OPTIND", "SHELLOPTS", "BASHOPTS", "PATH", "SHLVL", "PPID", "UID", "EUID"]);

const notThere = (name: string) => `${name}: not available here. This server runs commands in a small built-in shell: only shell text commands and python3.`;
const tooLong = (steps: number) => `[Stopped: more than ${steps.toLocaleString("en")} commands or rounds of a loop. Use python3 for this.]`;

const encoder = new TextEncoder();
function cut(text: string, most: number): string {
  if (text.length * 3 <= most) return text;
  const bytes = encoder.encode(text);
  return bytes.length <= most ? text : `${new TextDecoder().decode(bytes.subarray(0, most)).replace(/\uFFFD$/, "")}\n[Output stopped being recorded after ${Math.round(most / 1024 / 1024)} MB]`;
}

/** Runs one command. Everything it reads or changes, and every program, is asked for. */
export async function runShell(start: Pick<EngineStart, "folder" | "environment" | "limits"> & { command: string; stdin?: string | undefined }, asks: Asks): Promise<EngineDone> {
  const { limits } = start;
  const files = new AskedFiles(asks, limits.fileBytes);
  const customCommands = programs.map((name) => defineCommand(name, async (args, { stdin, cwd, env, exportedEnv }) => {
    try {
      const { value } = asks({ type: "ask", what: "program", name, args, stdin: stdin as unknown as string, folder: cwd, environment: exportedEnv ?? Object.fromEntries(env) });
      return { stdout: value.output, stdoutKind: "bytes", stderr: new TextDecoder().decode(Uint8Array.from(value.errors, (letter) => letter.charCodeAt(0))), exitCode: value.exitCode };
    } catch (error) {
      if (!(error instanceof AskError)) throw error;
      return { stdout: "", stderr: `${error.refusal ?? `${name}: ${error.message}`}\n`, exitCode: 126 };
    }
  }));
  const steps = limits.steps;
  const bash = new Bash({
    // Nothing here may wait for the clock of the system: that takes a file which this program can no longer open.
    sleep: async (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); },
    fs: files, cwd: start.folder, env: { ...start.environment }, commands, customCommands,
    executionLimits: {
      maxCommandCount: steps, maxLoopIterations: steps, maxAwkIterations: steps, maxSedIterations: steps, maxJqIterations: steps, maxExecutionTimeMs: limits.timeMs,
      maxOutputSize: 64 * 1024 * 1024, maxInputBytes: 256 * 1024 * 1024, maxLiveBytes: 256 * 1024 * 1024, maxFileSystemBytes: 64 * 1024 * 1024,
    },
  });
  let result: Pick<BashExecResult, "stdout" | "stderr" | "exitCode" | "env">;
  try { result = await bash.exec(start.command, { rawScript: true, ...(start.stdin === undefined ? {} : { stdin: start.stdin, stdinKind: "bytes" }) }); } catch (error) {
    // The shell gives up as a whole when a file it has already opened cannot be written.
    if (!(error instanceof Error) || !("code" in error)) throw error;
    result = { stdout: "", stderr: `bash: ${error.message}\n`, exitCode: 1, env: start.environment };
  }
  // The two are not made one inside the shell, because it would then send errors through pipes as well.
  let output = (result.stdout + (result.stdout && result.stderr && !result.stdout.endsWith("\n") ? "\n" : "") + result.stderr).replace(/^(?:bash: (?:line \d+: )?)([^\s:]+): command not found$/gm, (_, name: string) => notThere(name));
  output = output.replace(/^bash: (\S+): command not available in browser environments\..*$/gm, (_, name: string) => notThere(name));
  output = output.replace(/^.*(?:increase executionLimits\.|iteration limit exceeded|exceeded maximum iterations).*$/gm, tooLong(steps));
  const unsaid = [...files.refusals].filter((sentence) => !output.includes(sentence)).map((sentence) => `[${sentence}]\n`);
  if (unsaid.length && output && !output.endsWith("\n")) output += "\n";
  const { PWD: folder = start.folder } = result.env;
  return {
    type: "done", exitCode: result.exitCode, output: cut(output, limits.outputBytes) + unsaid.join(""), folder: folder.startsWith("/") ? folder : start.folder,
    environment: Object.fromEntries(Object.entries(result.env).filter(([name]) => /^[A-Za-z_]\w*$/.test(name) && !ofTheShell.has(name))),
  };
}
