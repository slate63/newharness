import type { RunningCore } from "../../packages/core/src/index.ts";
import type { CommandEngine } from "../../packages/core/src/workspace/engines/engine.ts";
import { switchedOff } from "../../packages/core/src/workspace/engines/engine.ts";
import { enginesOf } from "../../packages/core/src/workspace/engines/engines.ts";

export const whyNot = "bwrap: No permissions to create a new namespace";

/** Makes a server one without a sandbox, where commands go to the built-in shell. The shell itself only notes them here and gives back `output`. */
export function onBuiltInShell({ services }: Pick<RunningCore, "services">, output: (command: string) => string = () => "out"): string[] {
  const ran: string[] = [];
  const status = () => {
    const on = services.settings().builtInEngine;
    return { engine: on ? "built-in" : "none", reason: on ? whyNot : switchedOff, background: false, network: false, device: null } as const;
  };
  const open = (): CommandEngine => ({
    status, longestMs: 1000, background: () => [], close: async () => {},
    run: async (command: string) => { ran.push(command); return { exitCode: 0, output: output(command), timedOut: false, stopped: false }; },
  });
  services.sandbox = () => ({ available: false, reason: whyNot });
  // Where the tests run there can be a real sandbox, which would come first.
  enginesOf(services).set("sandbox", { status: () => undefined, open });
  enginesOf(services).set("built-in", { status, open });
  return ran;
}
