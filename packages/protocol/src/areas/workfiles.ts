import { z } from "zod";
import { type AccessOf, done, id, method } from "../method.ts";

/** One change to a file, as its history shows it. `undoable` is false when what was there before is not kept. */
export const FileAct = z.object({ act: id, at: z.string(), by: z.enum(["person", "assistant"]), what: z.enum(["made", "changed", "moved", "removed"]), undoable: z.boolean() });
export type FileAct = z.infer<typeof FileAct>;

/** From the top of the workspace. One that begins with `/workspace/` is taken too. */
const path = z.string().min(1).max(1000);
const hash = z.string().length(64);
/** The answers to the questions that `helper` and `acts-later` stand for. An API key cannot give the second. */
const evenIf = { evenIfHelper: z.boolean().optional(), evenIfActsLater: z.boolean().optional() };

/** What the upload of one file answers. */
export const SavedFile = z.object({ act: id, hash, bytes: z.number() });
export type SavedFile = z.infer<typeof SavedFile>;

/**
 * An answer that nothing was done names the first question that is open. `helper`: a helper that works now may change it. `acts-later`: the file can make
 * programs run or change what the assistant is told.
 */
export const workfilesMethods = {
  /** `base` is the hash the text began from; null means that no such file may exist. Line ends and a byte order mark stay as they were. */
  "workspaces.saveFile": method(z.object({ id, path, text: z.string().max(1_000_000), base: hash.nullable(), ...evenIf }), z.discriminatedUnion("saved", [
    SavedFile.extend({ saved: z.literal(true) }),
    /** With `changed` and `exists`, `current` and `hash` are of what stands there now. `current` is null when that cannot be edited. */
    z.object({ saved: z.literal(false), reason: z.enum(["changed", "exists", "gone", "helper", "acts-later"]), current: z.string().nullable(), hash: hash.nullable() }),
  ])),
  "workspaces.makeFolder": method(z.object({ id, path }), done),
  /** Never over something that exists. */
  "workspaces.move": method(z.object({ id, from: path, to: path, ...evenIf }), z.discriminatedUnion("moved", [
    z.object({ moved: z.literal(true), act: id }), z.object({ moved: z.literal(false), reason: z.enum(["exists", "helper", "acts-later"]) }),
  ])),
  /**
   * `everything`: also a folder that holds files. `forGood`: also what cannot be kept for an undo. Neither stands for the other. `too-large` and `no-room`
   * come before `holds-files`, so for a folder with `files` in it one question can ask for both. `act` is null when it is gone for good.
   */
  "workspaces.remove": method(z.object({ id, path, everything: z.boolean().optional(), forGood: z.boolean().optional(), ...evenIf }), z.discriminatedUnion("removed", [
    z.object({ removed: z.literal(true), act: id.nullable() }), z.object({ removed: z.literal(false), reason: z.enum(["holds-files", "too-large", "no-room", "helper", "acts-later"]), files: z.number().int() }),
  ])),
  "workspaces.fileHistory": method(z.object({ id, path }), z.array(FileAct).max(100)),
  /** `forGood`: also when what stands there now cannot be kept, and is gone for good by the undo. */
  "workspaces.undoFile": method(z.object({ id, act: id, forGood: z.boolean().optional() }), z.discriminatedUnion("undone", [
    z.object({ undone: z.literal(true) }), z.object({ undone: z.literal(false), reason: z.enum(["too-large", "no-room"]) }),
  ])),
};
export const workfilesAccess = {
  "workspaces.saveFile": "change", "workspaces.makeFolder": "change", "workspaces.move": "change", "workspaces.remove": "change", "workspaces.fileHistory": "read", "workspaces.undoFile": "change",
} as const satisfies AccessOf<typeof workfilesMethods>;
export const workfilesEvents = [
  /** Files of a workspace changed. At most 100 paths; an empty list means: look again. */
  z.object({ type: z.literal("workspace.files"), id, paths: z.array(z.string()).max(100), by: z.enum(["person", "assistant", "command"]) }),
] as const;
