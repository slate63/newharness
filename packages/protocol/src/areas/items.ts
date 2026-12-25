import { z } from "zod";
import * as e from "../entities.ts";
import { type AccessOf, done, id, method } from "../method.ts";

const title = z.string().trim().min(1).max(200);
export const LibraryKind = z.enum([...e.PanelType.options, "file"]);
export type LibraryKind = z.infer<typeof LibraryKind>;
/** `chat` is the title of the conversation, empty for a reference file of a project. */
export const LibraryEntry = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("item"), item: e.PanelItem, /** How its text begins. Empty for pages, drawings and diagrams. */ start: z.string(), chat: z.string(), projectId: id.nullable(), /** It stays without a chat. */ kept: z.boolean() }),
  z.object({ kind: z.literal("file"), source: z.enum(["attachment", "project", "made"]), id, name: z.string(), mediaType: z.string(), bytes: z.number(), at: z.string(), conversationId: id.nullable(), chat: z.string(), projectId: id.nullable() }),
]);
export type LibraryEntry = z.infer<typeof LibraryEntry>;
/** The formats that suit each kind of item, whether or not this server can make them yet. */
export const exportsOf: Readonly<Record<e.PanelType, readonly e.ExportFormat[]>> = { markdown: ["docx", "md"], slides: ["pptx", "md"], sheet: ["xlsx", "csv"], code: [], html: [], svg: [], diagram: [] };
/** A project, or a folder of a workspace, with "" for its top. */
const KeepTo = z.union([z.object({ projectId: id }), z.object({ workspaceId: id, folder: z.string().max(1000) })]);
const paper = z.enum(["a4", "letter"]).optional();
const pictures = z.array(z.string().max(2_500_000)).max(40).optional();
const TextChange = z.tuple([z.number().int().min(0), z.number().int().min(0), z.string()]);

export const itemsMethods = {
  /** Without a conversation it is made in the library. */
  "panel.create": method(z.object({ conversationId: id.optional(), type: e.PanelType, title, language: z.string().max(40).optional(), content: z.string().max(1_000_000) }), e.PanelItem),
  /** Exactly one of `content` and `changes`: [from, to, insert] in the text with `baseHash`, ascending. `conflict` when the newest text is another. */
  "panel.save": method(z.object({ conversationId: id, id, baseHash: z.string().length(64), content: z.string().max(1_000_000).optional(), changes: z.array(TextChange).max(5000).optional() }), e.PanelItem),
  "panel.update": method(z.object({ conversationId: id, id, title: title.optional(), language: z.string().max(40).optional(), dataOpen: z.boolean().optional() }), e.PanelItem),
  "panel.delete": method(z.object({ conversationId: id, id }), done),
  /** Copies the newest version. The original stays. */
  "panel.copyTo": method(z.object({ conversationId: id, id, to: z.discriminatedUnion("place", [z.object({ place: z.literal("chat"), id }), z.object({ place: z.literal("new-chat") }), z.object({ place: z.literal("library") })]) }), e.PanelItem),
  /** Makes a file of an item. `pictures`: its diagrams as PNG in base64, in their order, with an empty text for one that could not be drawn. A diagram without a picture is written as its source. `lost` says what is not in the file as it is on the screen. */
  "panel.export": method(z.object({ conversationId: id, id, version: z.number().int().optional(), format: e.ExportFormat, paper, pictures }), z.object({ ticket: z.string(), lost: z.array(z.string()).max(20) })),
  /** Puts the newest version as a file into a project or a workspace, made as by `panel.export`, or with `source` its text as it is. It replaces nothing, and `name` is the one that was free. */
  "panel.keep": method(z.object({ conversationId: id, id, format: z.enum([...e.ExportFormat.options, "source"]), paper, pictures, to: KeepTo }), z.object({ name: z.string(), lost: z.array(z.string()).max(20) })),
  /** Items and files of all conversations that are not incognito and of all projects, the last changed first. `query` looks in titles and texts of items and in names of files. `after`: `next` of the answer before, with everything else as it was. */
  "library.list": method(z.object({ query: z.string().max(300).optional(), kinds: z.array(LibraryKind).max(8).optional(), /** Null: those without a project. */ projectId: id.nullable().optional(), /** Only the item with this id. */ item: id.optional(), after: z.string().max(100).optional() }), z.object({ entries: z.array(LibraryEntry), next: z.string().nullable() })),
  /** Downloads an attached file. */
  "library.attachment": method(z.object({ conversationId: id, id }), z.object({ ticket: z.string() })),
  /** What was entered in a page, as pairs of name and value. `revision` counts its changes; 0 when nothing was ever kept. */
  "panel.data": method(z.object({ conversationId: id, id }), z.object({ values: z.array(z.tuple([z.string(), z.string()])), revision: z.number().int() })),
  /** Merges into what is kept, name by name; null takes a name away. Only for a page, and not for one with a password field. All of it is kept or nothing. */
  "panel.saveData": method(z.object({ conversationId: id, id, changes: z.array(z.tuple([z.string().max(200), z.string().max(100_000).nullable()])).max(200) }), z.object({ revision: z.number().int() })),
  "panel.clearData": method(z.object({ conversationId: id, id }), done),
};
export const itemsAccess = { "panel.create": "change", "panel.save": "change", "panel.update": "change", "panel.delete": "change", "panel.copyTo": "change", "panel.export": "read", "panel.keep": "change", "library.list": "read", "library.attachment": "read", "panel.data": "read", "panel.saveData": "change", "panel.clearData": "change" } as const satisfies AccessOf<typeof itemsMethods>;
export const itemsEvents = [
  z.object({ type: z.literal("panel.deleted"), conversationId: id, id }),
  /** What was entered in a page changed, here or in another window. A value of null: the name is gone. */
  z.object({ type: z.literal("panel.data-changed"), conversationId: id, id, revision: z.number().int(), changes: z.array(z.tuple([z.string(), z.string().nullable()])) }),
] as const;
