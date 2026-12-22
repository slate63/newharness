/** A small stand-in for a side-panel tool with four actions. It keeps items in memory and answers as the tool will, so that a model's calls can be tried before the tool is built. */
import { nearestPassage, unifiedDiff } from "../../packages/core/src/tools/files.ts";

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
const downloads: Record<string, string> = { markdown: "Word or PDF", sheet: "Excel or CSV", slides: "PowerPoint or PDF" };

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
    return [shown(item), ...problems(item), ...(downloads[type] ? [`The user can download it as ${downloads[type]}.`] : [])].join("\n");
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
  const number = (value: number) => value.toLocaleString("en-US");
  const shorter = before > 2000 && content.length < before / 2 ? [`It is now ${number(content.length)} characters, before ${number(before)}. Put back with edit what was left out by mistake.`] : [];
  return [shown(item), ...shorter, ...problems(item)].join("\n");
}

const numbered = /^\s*\d+\t/;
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
  let wanted = oldText;
  let next = newText;
  let count = item.text.split(wanted).length - 1;
  if (count === 0 && oldText.split("\n").every((line) => numbered.test(line))) {
    const bare = (value: string) => value.split("\n").map((line) => line.replace(numbered, "")).join("\n");
    wanted = bare(oldText);
    next = bare(newText);
    count = wanted ? item.text.split(wanted).length - 1 : 0;
  }
  if (count === 0) return `old_text was not found in "${item.title}". The nearest passage is:\n${nearestPassage(item.text, oldText)}\nCopy the text exactly, without the line numbers.`;
  if (count > 1) return `old_text appears ${count} times in "${item.title}". Include more of the lines around it.`;
  if (wanted === next) return "old_text and new_text are the same, so there is nothing to change.";
  save(item, item.text.replace(wanted, () => next), title);
  return [shown(item), ...problems(item)].join("\n");
}

function read(item: PanelStandIn, start: number): string {
  item.known = item.text;
  const lines = item.text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  if (start > lines.length) return `"${item.title}" has only ${lines.length} lines.`;
  let room = Math.floor(outputCap / 0.29) - 300;
  const part: string[] = [];
  for (const [index, line] of lines.slice(start - 1).entries()) {
    const text = `${start + index}\t${line}`;
    room -= text.length + 1;
    if (room < 0 && part.length) break;
    part.push(text);
  }
  const end = start + part.length - 1;
  return part.join("\n") + (end < lines.length ? `\n[Lines ${start} to ${end} of ${lines.length}. Continue with start: ${end + 1}.]` : "");
}

/** The commonest mistakes only: rows of the wrong length and crowded slides. */
function problems(item: PanelStandIn): string[] {
  if (item.type === "sheet") return sheetProblems(item.text).slice(0, 5);
  if (item.type === "slides") return slideProblems(item.text).slice(0, 5);
  return [];
}

function sheetProblems(text: string): string[] {
  const found: string[] = [];
  let header = 0;
  let row = 0;
  for (const cells of csvRows(text)) {
    if (cells.length === 1 && cells[0]?.startsWith("# ")) { header = 0; row = 0; continue; }
    if (cells.length === 1 && !cells[0]?.trim()) continue;
    row++;
    if (row === 1) header = cells.length;
    else if (cells.length !== header) found.push(`Row ${row} has ${cells.length} cells, the header has ${header}. Put text with a comma in double quotes.`);
  }
  return found;
}

/** Commas, double quotes, a doubled quote inside; a cell in quotes may hold line ends. */
function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let at = 0; at < text.length; at++) {
    const sign = text[at] as string;
    if (quoted) {
      if (sign !== '"') cell += sign;
      else if (text[at + 1] === '"') { cell += '"'; at++; }
      else quoted = false;
    } else if (sign === '"' && cell === "") quoted = true;
    else if (sign === ",") { cells.push(cell); cell = ""; }
    else if (sign === "\n") { rows.push([...cells, cell]); cells = []; cell = ""; }
    else if (sign !== "\r") cell += sign;
  }
  return [...rows, [...cells, cell]];
}

function slideProblems(text: string): string[] {
  const bullets = [0];
  let fenced = false;
  let notes = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("```")) fenced = !fenced;
    else if (fenced) continue;
    else if (line.trim() === "---") { bullets.push(0); notes = false; }
    else if (line.startsWith("Notes:")) notes = true;
    else if (!notes && /^\s*(?:[-*+]|\d+\.)\s/.test(line)) bullets[bullets.length - 1] = (bullets.at(-1) ?? 0) + 1;
  }
  return bullets.flatMap((count, index) => (count > 7 ? [`Slide ${index + 1} has ${count} bullets. Split it: more than 7 are hard to read.`] : []));
}
