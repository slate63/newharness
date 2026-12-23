import type { IsolationArea } from "./index.ts";

/** Taking back a list of another person's answers that nothing was removed. `tests/unit/chats/memory-import.test.ts` tries that, and reading too. */
export const area: IsolationArea = { own: async () => {}, attacks: () => ({}), ownOnly: ["memory.readImport", "memory.splitText", "memory.import", "memory.undoImport", "memory.export"] };
