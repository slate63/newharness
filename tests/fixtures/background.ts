import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BackgroundState, EnginePlace } from "../../packages/core/src/workspace/engines/engine.ts";
import { enginesOf } from "../../packages/core/src/workspace/engines/engines.ts";
import type { CommandStatus } from "../../packages/protocol/src/index.ts";
import type { TestServer } from "./server.ts";

type Running = { state: BackgroundState; place: EnginePlace };

/** A place for commands that runs nothing: a background command prints and ends when the test says so. */
export function madeUpBackground(server: TestServer) {
  const status: CommandStatus = { engine: "sandbox", reason: "", background: true, network: false, device: null };
  /** By the command, which each test gives only once. */
  const all = new Map<string, Running>();
  const of = (command: string): Running => { const found = all.get(command); if (!found) throw new Error(`${command} was not started`); return found; };
  enginesOf(server.core.services).set("sandbox", {
    status: () => status,
    open: (place) => {
      const states: BackgroundState[] = [];
      return {
        status: () => status, longestMs: 1000, background: () => states, close: async () => {},
        run: async () => ({ exitCode: 0, output: "done\n", timedOut: false, stopped: false }),
        // Counts from 1 for each conversation, and again after a restart.
        runInBackground: async (command) => {
          const handle = `bg${states.length + 1}`;
          const state: BackgroundState = { handle, command, running: true, exitCode: null, outputPath: `/spill/${handle}.txt`, startedAt: new Date().toISOString(), endedAt: null };
          states.push(state);
          all.set(command, { state, place });
          print(command, "");
          return { handle, outputPath: state.outputPath };
        },
        stopBackground: async (handle, by = "assistant") => {
          const state = states.find((each) => each.handle === handle && each.running);
          if (state) Object.assign(state, { running: false, stoppedBy: by, endedAt: new Date().toISOString() });
          return state !== undefined;
        },
      };
    },
  });
  function print(command: string, output: string | Buffer): void {
    const { state, place } = of(command);
    mkdirSync(place.spillFolder, { recursive: true });
    writeFileSync(join(place.spillFolder, `${state.handle}.txt`), output);
  }
  /** It ends by itself, `seconds` after it began. */
  const end = (command: string, exitCode: number | null, seconds: number, output?: string): void => {
    if (output !== undefined) print(command, output);
    const { state, place } = of(command);
    Object.assign(state, { running: false, exitCode, endedAt: new Date(Date.parse(state.startedAt) + seconds * 1000).toISOString() });
    place.ended?.();
  };
  return { print, end };
}
