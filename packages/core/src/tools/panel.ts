import { checkSlides, parseSheet } from "@newharness/documents";
import type { PanelItem } from "@newharness/protocol";
import { z } from "zod";
import { asSource, plainName, quoteOutside, unquoteOutside } from "../conversation/source.ts";
import { pointedAt, stillStands } from "../items/about.ts";
import { beforeChange, canEdit, changedBy, difference, knownVersions } from "../items/news.ts";
import { entriesOf } from "../items/page-data.ts";
import type { Panel } from "../panel/panel.ts";
import type { UserSpace, UserSpaces } from "../users/space.ts";
import { numberedPart } from "./numbered.ts";
import { type Replaced, replaceOnce } from "./replace.ts";
import { defineTool, type ToolOutput } from "./tool.ts";

/** What the model is told of the tool. How well a model uses these words is measured by `tests/conformance/panel.ts`, which takes them from here. */
export const panelWords = {
  name: "panel",
  description: "Show something beside the chat that the user will keep, edit or hand on; not for short answers. Types: markdown (a document), sheet (a table, list, tracker or budget the user fills in), slides (a presentation), code, svg, diagram (Mermaid), html (one complete page with its own style and script; no network; may load /panel-lib/chart.js or /panel-lib/d3.js; localStorage keeps what the user enters). The user can change an item too; you are told. To change a part, use edit: old_text is an exact copy of a passage that appears once. Use update only to rewrite everything. sheet is CSV whose first row names the columns, with an optional kind: Paid [number], Due [date], Done [yes/no], State [open|done]; cells may be formulas such as =SUM(B2:B9). slides is Markdown with a line --- between slides, each starting with a # title.",
  parameters: z.object({
    action: z.enum(["create", "edit", "update", "read"]),
    id: z.string().optional().describe("The item, for edit, update and read"),
    type: z.enum(["markdown", "sheet", "slides", "code", "html", "svg", "diagram"]).optional().describe("For create"),
    title: z.string().max(200).optional(),
    language: z.string().max(40).optional().describe("For code"),
    content: z.string().min(1).optional().describe("For create and update: all of it"),
    old_text: z.string().min(1).optional().describe("For edit. Leave out to replace the passage the user pointed at"),
    new_text: z.string().optional().describe("For edit"),
    start: z.number().int().min(1).max(1_000_000).optional().describe("For read: first line"),
  }),
};

const downloads: Partial<Record<PanelItem["type"], string>> = { markdown: "Word or PDF", sheet: "Excel or CSV", slides: "PowerPoint or PDF" };
/** Said once, when an item is new. */
export const canDownload = (type: PanelItem["type"]): string[] => (downloads[type] ? [`The user can download it as ${downloads[type]}.`] : []);
/** What is wrong in a sheet, or too much on a slide, in at most five sentences that the model can act on. */
export function problemsIn(type: PanelItem["type"], text: string): string[] {
  const problems = type === "sheet" ? parseSheet(text).problems : type === "slides" ? checkSlides(text) : [];
  // They name columns and sheets, which can be in the words of others.
  return problems.slice(0, 5).map((problem) => quoteOutside(problem.replace(/\s+/g, " ")));
}
/** Said when a rewritten item lost more than half of a long text. */
export function muchShorter(before: number, after: number, edits = true): string[] {
  const number = (value: number) => value.toLocaleString("en-US");
  return before > 2000 && after < before / 2 ? [`It is now ${number(after)} characters, before ${number(before)}.${edits ? " Put back with edit what was left out by mistake." : ""}`] : [];
}

const noOldText = "Give old_text: a passage copied exactly.";
const missing = (text: string): ToolOutput => ({ ok: false, text, summary: "something is missing" });
const nameOf = ({ title }: PanelItem): string => `"${plainName(title)}"`;
const newestOf = ({ versions }: PanelItem): number => versions.at(-1)?.number ?? 1;

export const panelTool = (spaces: UserSpaces, panel: Panel, changed: (userId: string, item: PanelItem) => void) => {
  /** What a result says for the interface. A `version` in it is one that the model knows from then on. */
  const facts = ({ id, title, type }: PanelItem) => ({ itemId: id, title, type });
  const seen = (space: UserSpace, item: PanelItem) => { const version = newestOf(item); panel.markSeen(space, item.conversationId, item.id, version); return { version }; };

  /** `lines` is what else the model has to hear. `foreign`: that shows text of the item, which is not the model's or the person's. */
  function shown(space: UserSpace, item: PanelItem, how: string, lines: string[], foreign = false): ToolOutput {
    changed(space.id, item);
    const version = newestOf(item);
    const problems = problemsIn(item.type, panel.content(space, item.conversationId, item.id).content);
    return {
      text: [`Shown to the user as ${nameOf(item)}, id ${item.id}, version ${version}. Do not repeat its content in your reply.`, ...lines, ...problems, ...(how === "made" ? canDownload(item.type) : [])].join("\n"),
      summary: `${how} ${nameOf(item)}`, detail: { ...facts(item), version, ...(foreign || (item.outside && problems.length) ? { foreign: true } : {}) },
    };
  }

  /** What the person entered in a page, with the first part of its source. Only when they let the model read it, and never more than `most` characters. */
  function enteredIn(space: UserSpace, item: PanelItem, most: number): { text: string; holds: boolean } {
    if (!item.dataOpen) return { text: "The user has not let you read what is entered. They can in the item's menu.", holds: false };
    const { values } = entriesOf(panel, space, item.conversationId, item.id);
    if (!values.length) return { text: "Nothing is entered in it.", holds: false };
    const name = `What the user entered in ${plainName(item.title)}`;
    const all = values.map(([key, value]) => `${key}: ${value}`).join("\n");
    // What could pass for a tag gets longer when it is marked, so it is cut until it fits.
    let shown = all.slice(0, most), text = asSource(name, shown);
    while (text.length > most && shown) { shown = shown.slice(0, Math.floor(shown.length * 0.8)); text = asSource(name, shown); }
    return { text: shown.length < all.length ? `${text}\n[Cut. There are ${all.length} characters.]` : text, holds: true };
  }

  function read(space: UserSpace, item: PanelItem, start: number, whole: number): ToolOutput {
    const entered = item.type === "html" && start === 1 ? enteredIn(space, item, Math.floor(whole / 0.29 / 2)) : undefined;
    const { text, detail, ...rest } = readText(space, item, start, entered ? whole - Math.ceil((entered.text.length + 1) * 0.29) : whole);
    if (!entered) return { text, detail, ...rest };
    return { ...rest, text: `${text}\n${entered.text}`, detail: { ...(detail as object), ...(entered.holds ? { foreign: true, entered: true } : {}) } };
  }
  function readText(space: UserSpace, item: PanelItem, start: number, outputCap: number): ToolOutput {
    const { content } = panel.content(space, item.conversationId, item.id);
    const part = numberedPart(content, { start, outputCap, mark: item.outside ? (lines) => asSource(item.title, lines) : undefined });
    const detail = { ...facts(item), read: true };
    if (part.lines === 0) return { text: `${nameOf(item)} is empty.`, summary: `read ${nameOf(item)}, empty`, detail: { ...detail, ...seen(space, item) } };
    if (start > part.lines) return { ok: false, text: `${nameOf(item)} has only ${part.lines} lines.`, summary: "past the end", detail };
    // A change made since the last request can stand in another part than this one, so the model is still to be told of it.
    const knows = knownVersions(space.storeFor(item.conversationId).path(item.conversationId)).get(item.id);
    const whole = start === 1 && part.end === part.lines;
    const all = whole || knows === undefined || !changedBy(item, knows);
    return { text: part.text, summary: `read ${nameOf(item)}, ${part.range}`, detail: { ...detail, ...(all ? seen(space, item) : {}), ...(item.outside ? { foreign: true } : {}) } };
  }

  /** What somebody else changed in an item since the model last knew it. Without the difference when that takes more than `most` characters. */
  function meanwhile(space: UserSpace, item: PanelItem, most: number): { by: "model" | "user"; text: string; differs: boolean } | undefined {
    const { conversationId, id, title, outside } = item;
    const knows = knownVersions(space.storeFor(conversationId).path(conversationId)).get(id);
    const by = changedBy(item, knows);
    if (!by) return undefined;
    const what = by === "model" ? `${nameOf(item)} was changed on another branch meanwhile` : `The user changed ${nameOf(item)} meanwhile`;
    const diff = knows ? difference(panel, space, item, knows)?.trimEnd() : undefined;
    const text = diff && `${what}:\n${outside ? asSource(title, diff) : diff}`;
    return text && text.length <= most ? { by, text, differs: true } : { by, text: `${what}. ${beforeChange(space, conversationId)}`, differs: false };
  }

  function rewrite(space: UserSpace, item: PanelItem, content: string, title: string | undefined, most: number): ToolOutput {
    const { conversationId, id, outside } = item;
    const news = meanwhile(space, item, most);
    if (news) {
      const next = !news.differs ? "" : news.by === "model" ? "\nCall again with what should stay." : "\nKeep their change, and call again.";
      return { ok: false, text: news.text + next, summary: `${nameOf(item)} was changed meanwhile`, detail: { ...facts(item), ...seen(space, item), ...(outside && news.differs ? { foreign: true } : {}) } };
    }
    const before = panel.content(space, conversationId, id).content.length;
    return shown(space, panel.update(space, conversationId, id, content, title), "updated", muchShorter(before, content.length, canEdit(space, conversationId)));
  }

  /** The text with the passage that the person marked replaced. That passage and no other, or none. */
  function replacePointed(space: UserSpace, { conversationId, id, versions }: PanelItem, content: string, newText: string): Replaced {
    const pointed = pointedAt(space.storeFor(conversationId).path(conversationId), id);
    if (!pointed) return { problem: noOldText, summary: "something is missing" };
    const { about, used } = pointed;
    const before = versions.some(({ number }) => number === about.version) ? panel.content(space, conversationId, id, about.version).content : undefined;
    if (used || before === undefined || !stillStands(about, before, content)) return { problem: "The passage the user pointed at has changed. Give old_text.", summary: "the passage has changed" };
    // Such tags had lost their meaning in what the model was shown.
    const next = quoteOutside(about.text) === about.text ? newText : unquoteOutside(newText);
    if (next === about.text) return { problem: "new_text is the same as the passage, so there is nothing to change.", summary: "no change" };
    return { after: content.slice(0, about.from) + next + content.slice(about.from + about.text.length) };
  }

  /** Without `oldText` it is the passage that the person marked. */
  function replace(space: UserSpace, item: PanelItem, oldText: string | undefined, newText: string, title: string | undefined, most: number): ToolOutput {
    const { conversationId, id, outside } = item;
    const { content } = panel.content(space, conversationId, id);
    const options = { name: nameOf(item), show: (passage: string) => { const fits = passage.slice(0, Math.max(200, most)); return outside ? asSource(item.title, fits) : fits; } };
    let replaced = oldText ? replaceOnce(content, oldText, newText, options) : replacePointed(space, item, content, newText);
    // The model copied what it was shown, in which tags that could pass for the app's own had lost their meaning.
    if (oldText && outside && "problem" in replaced && replaced.matches === 0 && unquoteOutside(oldText) !== oldText) {
      const again = replaceOnce(content, unquoteOutside(oldText), unquoteOutside(newText), options);
      if (!("problem" in again) || again.matches !== 0) replaced = again;
    }
    // Without a version, because the model does not know the whole text from this.
    if ("problem" in replaced) return { ok: false, text: replaced.problem, summary: replaced.summary, detail: { ...facts(item), ...(outside && replaced.matches === 0 ? { foreign: true } : {}) } };
    // The new version holds the changes of others too, and nobody would tell the model of them later.
    // Room is left for what may be wrong in the new text.
    const news = meanwhile(space, item, most - 800);
    const lines = news ? [news.text, ...(news.differs && news.by === "user" ? ["Keep their change."] : [])] : [];
    const done = shown(space, panel.update(space, conversationId, id, replaced.after, title), "changed", lines, outside && news?.differs);
    return oldText ? done : { ...done, detail: { ...(done.detail as object), pointed: true } };
  }

  return defineTool({
    ...panelWords,
    kinds: ["chat", "agent"],
    run: async ({ action, id, type, title: called, language = "", content, old_text, new_text, start = 1 }, { userId, conversation, outputCap }) => {
      const space = spaces.get(userId);
      const title = called?.trim() || undefined;
      /** Characters that fit into the answer beside its own words. More would be cut out of the middle. */
      const most = Math.floor(outputCap / 0.29) - 600;
      const withRoom = async (bytes: number, write: () => ToolOutput): Promise<ToolOutput> => {
        const release = await panel.ensureRoom(userId, bytes);
        try { return write(); } finally { release(); }
      };
      if (action === "create") {
        if (!type) return missing("Give a type: markdown, sheet, slides, code, html, svg or diagram.");
        if (!content) return missing("Give content: the whole text.");
        return withRoom(Buffer.byteLength(content), () => shown(space, panel.create(space, conversation.id, { type, title: title ?? "Untitled", content, language }), "made", []));
      }

      const items = panel.list(space, conversation.id);
      const found = items.find((item) => item.id === id) ?? items.find((item) => title !== undefined && [item.title.trim(), plainName(item.title).trim()].includes(title)) ?? (id === undefined && items.length === 1 ? items[0] : undefined);
      // Before the model is shown anything of an item, and that is also its title.
      if ((found ? [found] : items).some((item) => panel.hasWebText(space, conversation.id, item.id))) panel.markWeb(space, conversation.id);
      if (!found) return { ok: false, text: items.length ? `Say which item to ${action}. The items are: ${items.map((item) => `${item.id} ${nameOf(item)}`).join(", ")}.` : `There is nothing to ${action} yet. Use action create.`, summary: "no such item" };
      if (action === "read") return read(space, found, start, outputCap);

      /** As it is after the wait for room, in which others can change it. */
      const now = () => panel.get(space, conversation.id, found.id);
      if (action === "update") {
        if (!content) return missing("Give content: the whole text.");
        return withRoom(Buffer.byteLength(content), () => rewrite(space, now(), content, title, most));
      }
      if (new_text === undefined) return missing("Give new_text: the passage as it should be. Leave it empty to remove the passage.");
      if (!old_text && !pointedAt(space.storeFor(conversation.id).path(conversation.id), found.id)) return missing(noOldText);
      return withRoom(found.bytes + Buffer.byteLength(new_text), () => replace(space, now(), old_text, new_text, title, most));
    },
  });
};
