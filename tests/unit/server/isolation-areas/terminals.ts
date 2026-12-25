import { terminals } from "../../../../packages/core/src/terminals/terminals.ts";
import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = {
  own: async (_ada, made, server) => {
    const { spaces } = server.core.services;
    const all = terminals({ spaces });
    // A shell needs the sandbox, which a developer's machine may not have. What is asked here is whose terminal it is.
    const own = all.openSource;
    all.openSource = async () => {
      let ended: (code: number | null, why: string) => void = () => {};
      return { onData: (handler) => handler(Buffer.from("zanzibar")), onBusy: () => {}, onEnd: (handler) => { ended = handler; }, write: () => {}, resize: () => {}, pause: () => {}, resume: () => {}, end: () => ended(null, "") };
    };
    try { made.terminal = (await all.open(spaces.get(made.user), made.workspace, 80, 24)).id; } finally { all.openSource = own; }
  },
  attacks: ({ workspace, terminal }) => ({
    "terminals.list": { workspaceId: workspace }, "terminals.open": { workspaceId: workspace, cols: 80, rows: 24 }, "terminals.attach": { id: terminal }, "terminals.detach": { id: terminal },
    "terminals.input": { id: terminal, text: "ls\r" }, "terminals.resize": { id: terminal, cols: 100, rows: 30 }, "terminals.seen": { id: terminal, seq: 1 }, "terminals.close": { id: terminal },
  }),
  ownOnly: [],
};
