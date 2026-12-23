# 0014: Choosing when a conversation is compacted

The spec let each person choose a level from 50% to 90% of the window, in Settings only. The owner did not find it there, and wanted to choose it where the window is shown. The context meter now has the switch, the level and "Compact now"; Settings, General shows the same control. The setting is still one per person.

**The range is now 30% to 90%.** With a large window, compacting early keeps replies fast. Below 30%, the instructions, the tools and the summary could pass the level by themselves. Above 90%, no useful room is left for a reply. Protocol, server and slider read the range from `compactionLevels` in `packages/protocol`.

**What changed in the engine:**

- Older tool results are shortened 20 points before the level as before, but never below 60% of the level, so a low level does not shorten nearly everything.
- A compaction must win at least 15% of the window. What it would leave in place, which is the last summary and the message being answered, does not count. Without this, one long message made every step compact again.
- The message being answered is sent again as it was written, files included, also when the compaction comes in the middle of a long turn. Before, only its text was kept, and in the middle of a turn not even that.
- A reply asks for no more tokens than still fit, because some model programs refuse a request that asks for more.
- When even the summary request is too long, the newer half of a long turn is still summarised. Before, a turn made only of tool calls was dropped as a whole.

Jobs and helpers still always compact.

**The panel, changed on 2026-12-22 to a layout the owner chose.** On top how much is used, then one bar in which each part has its colour, the level as a choice in tokens, a row for each part with its size and share, what is kept free for compacting and what is free, what the assistant can look up on demand, the names behind the figures (`conversations.contextLists`, read when the panel opens), and "Compact now". The slider stays in Settings. What a summary must keep is given with `/compact`, no longer in the panel. The parts are brought to the same measure as the total, so that they add up.

**Checked by** `tests/unit/chats/engine.test.ts`, `tests/unit/server/server.test.ts` and `tests/e2e/auto-compact.spec.ts`.
