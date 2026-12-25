import { UserError } from "../errors.ts";
import type { CommandEngine } from "../workspace/engines/engine.ts";
import { Told } from "../workspace/terminal-source.ts";
import type { TerminalSource } from "./terminals.ts";

/** What the keys Ctrl and C send. */
const stopKey = "\u0003";
const leaves = /^\s*exit(?:\s+(\d{1,3}))?\s*;?\s*$/;
/** Without the codes that would act on the screen. */
const plain = (text: string): string => text.replace(/[^\P{Cc}\n\t]/gu, "?");

type LinesOptions = {
  engine: Pick<CommandEngine, "run" | "close" | "longestMs">;
  /** Where the first line starts. */
  folder: string;
  /** Awaited before each line. What it throws is shown in place of the line's output. */
  before: (signal: AbortSignal) => Promise<void>;
  log: (line: string) => void;
};

/**
 * A terminal without a screen, for the built-in shell: each thing that is written is one whole line, and the next one waits for its end. The folder and
 * the variables go on from line to line. What a line prints is shown when it ends, because only then is it known what of it went into a file or a pipe.
 */
export function openLines({ engine, folder: first, before, log }: LinesOptions): TerminalSource {
  const data = new Told<[Uint8Array]>();
  const busy = new Told<[boolean]>();
  const end = new Told<[number | null, string]>();
  let folder = first;
  let environment: Record<string, string> = {};
  let running: AbortController | undefined;
  let last: Promise<void> = Promise.resolve();
  let isEnding = false;

  const print = (text: string) => { if (text) data.tell(Buffer.from(text.replace(/\r?\n/g, "\r\n"))); };
  const printLine = (text: string) => print(text && !text.endsWith("\n") ? `${text}\n` : text);
  const prompt = () => print(`\u001b[0m\u001b[1;34m${plain(folder)}\u001b[0m $ `);
  const run = async (line: string, signal: AbortSignal): Promise<void> => {
    try {
      await before(signal);
      const result = await engine.run(line, { signal, folder, environment });
      // One that was stopped leaves everything as it was.
      folder = result.folder ?? folder;
      // Above the workspace there is nothing to work with, and a file named without its folder would not be found.
      if (![first, "/tmp"].some((root) => folder === root || folder.startsWith(`${root}/`))) folder = first;
      environment = result.environment ?? environment;
      printLine(result.output);
      if (result.timedOut) printLine(`[Stopped after ${engine.longestMs / 1000} seconds.]`);
      else if (result.stopped) printLine("^C");
    } catch (error) {
      if (!(error instanceof UserError)) log(`A line in a terminal: ${String(error)}`);
      printLine(`[${error instanceof UserError ? error.message : "This line could not be run because of an internal error."}]`);
    }
  };
  const finish = (code: number | null) => {
    if (isEnding) return;
    isEnding = true;
    running?.abort();
    void last.then(() => engine.close()).catch((error: unknown) => log(`The end of a terminal: ${String(error)}`)).then(() => end.tell(code, ""));
  };

  prompt();
  return {
    onData: (handler) => data.listen(handler), onBusy: (handler) => busy.listen(handler), onEnd: (handler) => end.listen(handler),
    write: (bytes) => {
      const text = Buffer.from(bytes).toString("utf8");
      if (isEnding) return;
      if (text === stopKey) { running?.abort(); return; }
      if (running) throw new UserError("conflict", "Wait until this line is done, or stop it.");
      const line = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
      print(`${plain(line).replaceAll("\n", "\n> ")}\n`);
      const exit = leaves.exec(line);
      if (exit) { finish(Number(exit[1] ?? 0) % 256); return; }
      if (!line.trim()) { prompt(); return; }
      running = new AbortController();
      busy.tell(true);
      last = run(line, running.signal).then(() => { running = undefined; busy.tell(false); if (!isEnding) prompt(); });
    },
    // It has no size, and one line prints only so much.
    resize: () => {}, pause: () => {}, resume: () => {},
    end: () => finish(null),
  };
}
