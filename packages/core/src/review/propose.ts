import { join } from "node:path";
import type { Review } from "@newharness/protocol";
import type { JsonSchema } from "@newharness/runtime";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { unquoteOutside } from "../conversation/source.ts";
import { UserError } from "../errors.ts";
import type { Caller, Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { asItWas, longestEdited } from "../workfiles/look.ts";
import { sayChanged } from "../workfiles/news.ts";
import { openQuestion } from "../workfiles/questions.ts";
import { workFiles } from "../workfiles/workfiles.ts";
import { enginesOf } from "../workspace/engines/engines.ts";
import { FileError } from "../workspace/files.ts";
import { textIn } from "../workspace/workspace.ts";
import { type AtModel, askInForm, shownPiece } from "./passes.ts";
import type { Reviews } from "./reviews.ts";

const schema: JsonSchema = { type: "object", required: ["old_text", "new_text"], additionalProperties: false, properties: { old_text: { type: "string" }, new_text: { type: "string" } } };
const Answer = z.object({ old_text: z.string().min(1), new_text: z.string() });
const noUse = "No usable change came back. Send it to the agent instead.";
const changedSince = "This file has changed since. Propose the change again.";
const longestCheck = 15_000;

/** Whether a file with this text parses, where that can be said. The text is never written for it. */
async function parses(s: Services, space: UserSpace, workspaceId: string, path: string, text: string): Promise<boolean> {
  if (/\.json$/i.test(path)) { try { JSON.parse(text); return true; } catch { return false; } }
  if (/\.ya?ml$/i.test(path)) { try { parseYaml(text, { logLevel: "silent" }); return true; } catch { return false; } }
  const engines = enginesOf(s);
  if (engines.status(space, { kind: "agent", workspaceId }).engine === "none") return true;
  const engine = engines.open(space, null, {
    userId: space.id, conversationId: null, workspaceId, folder: "/workspace", roots: () => [{ ...s.workspaceManager.rootFor(space, workspaceId), writable: false }], files: [], spillFolder: join(space.folder, "tmp"),
    egressSocket: async () => undefined, refusedHosts: () => [], hosts: () => [],
  });
  try { return (await engine.parses?.(path, text, AbortSignal.timeout(longestCheck))) === undefined; } finally { await engine.close(); }
}
const once = (text: string, passage: string): boolean => { const at = text.indexOf(passage); return at >= 0 && text.indexOf(passage, at + 1) < 0; };
const plain = (text: string): string => text.replaceAll("\r\n", "\n");

async function fileOf(s: Services, space: UserSpace, workspaceId: string, path: string): Promise<{ text: string; hash: string }> {
  const file = textIn(path, await s.workspaceManager.filesFor(space, workspaceId, "person").readBytes(path, longestEdited * 4));
  if (!file.utf8 || file.text.length > longestEdited) throw new UserError("invalid", "This file cannot be edited here.");
  return file;
}

/** Asks for the repair of one finding. What comes back is only shown, and only when it fits the file and leaves it whole. */
export async function propose(s: Services, reviews: Reviews, space: UserSpace, id: string, findingId: string, atModel: AtModel): Promise<Review> {
  const { workspaceId, pieces } = reviews.kept(space, id), { path, line, problem, state } = reviews.finding(space, id, findingId);
  if (state === "applied") throw new UserError("conflict", "This finding is done with.");
  await reviews.needSame(space, id, path);
  const piece = pieces.find((each) => each.path === path && each.from <= line && line <= each.to), before = await fileOf(s, space, workspaceId, path), text = plain(before.text);
  if (!piece) throw new UserError("conflict", noUse);
  const wasWhole = await parses(s, space, workspaceId, path, before.text);
  const message = `${shownPiece(piece)}\n\nRepair only this: "${problem}" (line ${line}). old_text is an exact copy of the passage to replace, without line numbers; it must appear once in the file. new_text is what stands there afterwards. Change as little as possible.`;
  for (let tries = 0; tries < 2; tries++) {
    const answer = await askInForm(atModel, message, schema, Answer, 1500);
    if (!answer) break;
    const old = unquoteOutside(plain(answer.old_text)), fresh = unquoteOutside(plain(answer.new_text));
    if (old === fresh || !once(text, old)) continue;
    if (wasWhole && !(await parses(s, space, workspaceId, path, asItWas(text.replace(old, () => fresh), before.text)))) continue;
    reviews.change(space, id, findingId, { proposal: { old, new: fresh, hash: before.hash } });
    return reviews.get(space, id);
  }
  throw new UserError("unavailable", noUse);
}

/** Writes what was proposed, as the person, so that it can be undone like any change of theirs. */
export async function apply(s: Services, reviews: Reviews, caller: Caller, id: string, findingId: string): Promise<Review> {
  const { space } = caller, { workspaceId } = reviews.kept(space, id), { path, proposal, state } = reviews.finding(space, id, findingId);
  if (!proposal || state === "applied") throw new UserError("conflict", state === "applied" ? "This finding is done with." : changedSince);
  await reviews.needSame(space, id, path);
  const question = await openQuestion(s, caller, workspaceId, [path], {});
  // A person has to see what such a file does, and this shows only a part of it.
  if (question === "acts-later") throw new UserError("refused", "This file acts later by itself. Change it in the editor.");
  if (question === "helper") throw new UserError("conflict", "A helper is changing this file. Wait until it is done.");
  const before = await fileOf(s, space, workspaceId, path), text = plain(before.text);
  if (before.hash !== proposal.hash || !once(text, proposal.old)) throw new UserError("conflict", changedSince);
  try {
    await workFiles(s).save(space, workspaceId, path, Buffer.from(asItWas(text.replace(proposal.old, () => proposal.new), before.text)), { by: { who: "person", conversationId: null }, base: before.hash });
  } catch (error) { throw error instanceof FileError && error.fileCode === "ECHANGED" ? new UserError("conflict", changedSince) : error; }
  sayChanged(s, space, workspaceId, [path], "person");
  reviews.change(space, id, findingId, { state: "applied" });
  return reviews.get(space, id);
}
