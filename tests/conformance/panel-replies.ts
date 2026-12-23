/** A small stand-in for the side-panel tool. It keeps items in memory and answers as the tool does, so that a model's calls can be tried without a server. */
import type { PanelType } from "../../packages/protocol/src/index.ts";
import { unifiedDiff } from "../../packages/core/src/tools/files.ts";
import { numberedPart } from "../../packages/core/src/tools/numbered.ts";
import { canDownload, muchShorter, problemsIn } from "../../packages/core/src/tools/panel.ts";
import { replaceOnce } from "../../packages/core/src/tools/replace.ts";

export type PanelStandIn = {
  id: string; title: string; type: string; text: string; version: number;
  /** The text the model last saw. When it differs from `text`, somebody else changed the item since. */
  known: string;
  /** That change was made on another branch of the conversation, not by the user. */
  branch?: boolean;
  /** The passage the user's last message points at. */
  pointed?: { from: number; text: string };
};
export type PanelCall = { action?: unknown; id?: unknown; type?: unknown; title?: unknown; content?: unknown; old_text?: unknown; new_text?: unknown; start?: unknown };

/** Tokens one result may take with a window of 32,768. */
const outputCap = 1638;
const string = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);

/** What the tool answers to a call. A call that changes something changes `items`. */
export function panelReply(items: PanelStandIn[], call: PanelCall): string {
  const action = string(call.action) ?? "";
  const title = string(call.title)?.trim();
  const content = string(call.content);
  if (action === "create") {
    const type = string(call.type);
    if (!type) return "Give a type: markdown, sheet, slides, code, html, svg or diagram.";
    if (!content) return "Give content: the whole text.";
    const item: PanelStandIn = { id: `item${items.length + 1}`, title: title || "Untitled", type, text: content, known: content, version: 1 };
    items.push(item);
    return [shown(item), ...problems(item), ...canDownload(type as PanelType)].join("\n");
  }
  if (!items.length) return `There is nothing to ${action} yet. Use action create.`;
  const item = items.find((entry) => entry.id === call.id) ?? items.find((entry) => entry.title === title) ?? (call.id === undefined && items.length === 1 ? items[0] : undefined);
  if (!item) return `Say which item to ${action}. The items are: ${items.map((entry) => `${entry.id} "${entry.title}"`).join(", ")}.`;
  if (action === "read") return read(item, typeof call.start === "number" ? call.start : 1);
  if (action === "edit") return edit(item, string(call.old_text), string(call.new_text), title);
  if (!content) return "Give content: the whole text.";
  return update(item, content, title);
}

const shown = (item: PanelStandIn): string => `Shown to the user as "${item.title}", id ${item.id}, version ${item.version}. Do not repeat its content in your reply.`;

function save(item: PanelStandIn, text: string, title: string | undefined): void {
  Object.assign(item, { text, known: text, version: item.version + 1, title: title || item.title });
}

function update(item: PanelStandIn, content: string, title: string | undefined): string {
  if (item.known !== item.text) {
    const difference = unifiedDiff(item.title, item.known, item.text).trimEnd();
    item.known = item.text;
    return item.branch
      ? `"${item.title}" was changed on another branch meanwhile:\n${difference}\nCall again with what should stay.`
      : `The user changed "${item.title}" meanwhile:\n${difference}\nKeep their change, and call again.`;
  }
  const before = item.text.length;
  save(item, content, title);
  const shorter = muchShorter(before, content.length);
  return [shown(item), ...shorter, ...problems(item)].join("\n");
}

function edit(item: PanelStandIn, oldText: string | undefined, newText: string | undefined, title: string | undefined): string {
  if (newText === undefined) return "Give new_text: the passage as it should be. Leave it empty to remove the passage.";
  if (!oldText) {
    const { pointed } = item;
    if (!pointed) return "Give old_text: a passage copied exactly.";
    const end = pointed.from + pointed.text.length;
    if (item.text.slice(pointed.from, end) !== pointed.text) return "The passage the user pointed at has changed. Give old_text.";
    save(item, item.text.slice(0, pointed.from) + newText + item.text.slice(end), title);
    return [shown(item), ...problems(item)].join("\n");
  }
  const replaced = replaceOnce(item.text, oldText, newText, { name: `"${item.title}"` });
  if ("problem" in replaced) return replaced.problem;
  save(item, replaced.after, title);
  return [shown(item), ...problems(item)].join("\n");
}

function read(item: PanelStandIn, start: number): string {
  item.known = item.text;
  const { text, lines } = numberedPart(item.text, { start, outputCap });
  return start > lines ? `"${item.title}" has only ${lines} lines.` : text;
}

const problems = (item: PanelStandIn): string[] => problemsIn(item.type as PanelType, item.text);
