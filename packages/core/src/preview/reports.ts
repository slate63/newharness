import type { ConversationEvent, PreviewEntry } from "@newharness/protocol";
import { plainName } from "../conversation/source.ts";
import type { ReadAddress } from "../feature.ts";
import type { UserSpace } from "../users/space.ts";

/** So much is kept of each preview, the newest of it. */
const mostEntries = 200;
const longestText = 20_000;
/** So many previews of a person keep what they reported, also after they have ended. */
const mostEach = 10;
const root = "/previews/";
const noLonger = "These reports are no longer kept. Ask the user to open the preview again.";

/** The address of a preview is the permission to see it. Whoever reads an error needs none of it, so it is taken out before anything is kept, with the host in front or without. */
export const withoutAddress = (text: string): string => text.replace(/(?:https?:\/\/[^\s/"'<>()]+)?\/preview\/[\w-]{20,}/gi, "");

type Told = { previewId: string; userId: string; conversationId: string; /** What it shows, as a sentence says it behind "the preview". */ name: string; path: string; entries: PreviewEntry[]; text: string; /** Errors that no notice has counted yet. */ fresh: number };
const pathOf = (file: string): string => root + file.split("/").map(encodeURIComponent).join("/");
type Shown = { id: string; userId: string; conversationId: string | null; file: string | null; port: number | null };
const isOurs = (event: ConversationEvent): boolean => event.kind === "notice" && event.body.label.startsWith("preview:");

/**
 * What the pages in previews said of themselves, for the model of the conversation that a preview belongs to. It lies in memory only. A page is not
 * believed: its words are given as text from outside, and nothing they say is done.
 */
export class PreviewReports {
  /** The one that reported last stands last. */
  #kept: Told[] = [];

  add(held: Shown, entries: readonly PreviewEntry[], text: string | undefined): void {
    const { id, userId, conversationId, file, port } = held;
    // One that was opened on the workspace's own page has no model to tell.
    if (conversationId === null) return;
    const told = this.#kept.find((each) => each.previewId === id) ?? { previewId: id, userId, conversationId, name: file === null ? `on port ${port}` : `of ${plainName(file)}`, path: file === null ? `${root}${port}` : pathOf(file), entries: [], text: "", fresh: 0 };
    told.entries = [...told.entries, ...entries.map((entry) => ({ ...entry, text: withoutAddress(entry.text) }))].slice(-mostEntries);
    told.fresh += entries.filter(({ level }) => level === "error").length;
    if (text !== undefined) told.text = withoutAddress(text).slice(-longestText);
    this.#kept = [...this.#kept.filter((each) => each !== told), told];
    const mine = this.#kept.filter((each) => each.userId === userId);
    if (mine.length > mostEach) this.#kept = this.#kept.filter((each) => each !== mine[0]);
  }
  /** Goes with the next message of the conversation, once for each new error. */
  notices(space: UserSpace, conversationId: string): { label: string; text: string }[] {
    return this.#of(space, conversationId).filter(({ fresh }) => fresh > 0).map((told) => {
      const count = told.fresh;
      told.fresh = 0;
      return { label: `preview:${told.previewId}`, text: `The preview ${told.name} reported ${count} ${count === 1 ? "error" : "errors"}. Read them at ${told.path}.` };
    });
  }
  /** `/previews/<path of the file>`, or `/previews/<port>`. Only the conversation of the preview and its helpers can read it. */
  readonly address: ReadAddress = {
    takes: (path) => path.startsWith(root), describe: "",
    read: async (path, { conversation }) => {
      const { id, parentId } = conversation;
      const told = this.#kept.findLast((each) => (each.conversationId === id || each.conversationId === parentId) && each.path === path);
      if (!told) return { ok: false, text: noLonger, summary: "no longer kept" };
      const entries = told.entries.map(({ level, text }) => `${level}: ${text}`);
      const text = [...(entries.length ? entries : ["Nothing was reported."]), "", "The text that can be seen on the page:", told.text || "(none)"].join("\n");
      return { text, summary: `read what the preview ${told.name} reported`, source: { name: `preview ${told.name}` } };
    },
  };
  endPerson(userId: string): void { this.#kept = this.#kept.filter((each) => each.userId !== userId); }
  clear(): void { this.#kept = []; }

  #of(space: UserSpace, conversationId: string): Told[] { return this.#kept.filter((each) => each.userId === space.id && each.conversationId === conversationId); }
}

/** Whether a page's words may be in the conversation: from the notice on, which leads to them. */
export const holdsReports = (space: UserSpace, id: string): boolean => space.storeFor(id).path(id).some(isOurs);
/** What the page showed can be the person's own. Read from the notices, because they are still there after a restart. */
export const reportsRead = (space: UserSpace, id: string): string[] =>
  space.storeFor(id).path(id).flatMap((event) => (event.kind === "notice" && isOurs(event) ? (/^The (preview o[fn] .+) reported \d+ errors?\. /.exec(event.body.text)?.[1] ?? "a preview") : []));
