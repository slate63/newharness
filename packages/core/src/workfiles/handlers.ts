import type { Result } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { Handlers, Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { FileError, isProtected } from "../workspace/files.ts";
import { asItWas } from "./look.ts";
import { sayChanged } from "./news.ts";
import { openQuestion, refuseKey } from "./questions.ts";
import { type By, NotRemoved, workFiles } from "./workfiles.ts";

const by: By = { who: "person", conversationId: null };
const hasCode = (error: unknown, code: FileError["fileCode"]): boolean => error instanceof FileError && error.fileCode === code;

/** What stands where a text was to be saved: its hash, and the text if it can be edited. Nothing when there is no file. */
async function standing(s: Services, space: UserSpace, id: string, path: string) {
  const hash = await s.workspaceManager.files(space, id).hash(path);
  if (hash === null) return undefined;
  const file = await workFiles(s).look(space, id, path).catch((error: unknown) => { if (error instanceof UserError && error.code === "not-found") return undefined; throw error; });
  return file && { file, hash: file.hash ?? hash, current: file.editable ? file.text : null };
}
type NotSaved = Extract<Result<"workspaces.saveFile">, { saved: false }>;
async function notSaved(s: Services, space: UserSpace, id: string, path: string, base: string | null): Promise<NotSaved> {
  const now = await standing(s, space, id, path);
  if (!now) return { saved: false, reason: "gone", current: null, hash: null };
  return { saved: false, reason: base === null ? "exists" : "changed", current: now.current, hash: now.hash };
}

export const workfilesHandlers: Handlers = {
  "workspaces.saveFile": {
    run: async ({ id, path, text, base, ...answers }, caller, s) => {
      const { space } = caller;
      // Before anything is asked of a computer that holds the files.
      s.workspaceManager.needHere(space, id);
      const question = await openQuestion(s, caller, id, [path], answers);
      if (question) return { saved: false, reason: question, current: null, hash: null };
      let content = text;
      if (base !== null) {
        const now = await standing(s, space, id, path);
        if (now?.hash !== base) return notSaved(s, space, id, path, base);
        if (now.file.text === null || !now.file.editable) throw new UserError("invalid", now.file.why ?? "This file cannot be edited.");
        content = asItWas(text, now.file.text);
      }
      try {
        const saved = await workFiles(s).save(space, id, path, Buffer.from(content), { by, base });
        sayChanged(s, space, id, [path], "person");
        return { saved: true, ...saved };
      } catch (error) {
        if (hasCode(error, "ECHANGED")) return notSaved(s, space, id, path, base);
        throw error;
      }
    },
  },
  "workspaces.makeFolder": {
    run: async ({ id, path }, { space }, s) => {
      await workFiles(s).makeFolder(space, id, path);
      sayChanged(s, space, id, [path], "person");
      return {};
    },
  },
  "workspaces.move": {
    run: async ({ id, from, to, ...answers }, caller, s) => {
      const question = await openQuestion(s, caller, id, [from, to], answers);
      if (question) return { moved: false, reason: question };
      try {
        const { act } = await workFiles(s).move(caller.space, id, from, to, by);
        sayChanged(s, caller.space, id, [from, to], "person");
        return { moved: true, act };
      } catch (error) {
        if (hasCode(error, "EEXIST")) return { moved: false, reason: "exists" };
        throw error;
      }
    },
  },
  "workspaces.remove": {
    run: async ({ id, path, everything = false, forGood = false, ...answers }, caller, s) => {
      const question = await openQuestion(s, caller, id, [path], answers);
      if (question) return { removed: false, reason: question, files: 0 };
      try {
        const { act } = await workFiles(s).remove(caller.space, id, path, { by, everything, forGood });
        sayChanged(s, caller.space, id, [path], "person");
        return { removed: true, act };
      } catch (error) {
        if (error instanceof NotRemoved) return { removed: false, reason: error.reason, files: error.files };
        // Also when only a part could be deleted.
        if (error instanceof UserError && error.code === "conflict") sayChanged(s, caller.space, id, [], "person");
        throw error;
      }
    },
  },
  "workspaces.fileHistory": { run: ({ id, path }, { space }, s) => workFiles(s).history(space, id, path) },
  "workspaces.undoFile": {
    run: async ({ id, act, forGood = false }, caller, s) => {
      const work = workFiles(s);
      const paths = work.changedBy(caller.space, id, act);
      if (paths.some((path) => isProtected(path.replace(/\/$/, "")))) refuseKey(caller);
      try { await work.undo(caller.space, id, act, { forGood }); } catch (error) {
        if (error instanceof NotRemoved) return { undone: false, reason: error.reason === "no-room" ? "no-room" : "too-large" };
        if (error instanceof UserError && error.code === "conflict") sayChanged(s, caller.space, id, [], "person");
        throw error;
      }
      sayChanged(s, caller.space, id, paths, "person");
      return { undone: true };
    },
  },
};
