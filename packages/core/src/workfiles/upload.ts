import { SavedFile } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { UploadRoute } from "../feature.ts";
import { discard } from "../server/body.ts";
import type { Route } from "../server/http.ts";
import type { Services } from "../server/services.ts";
import { fromOwnPageOrKey } from "../web/origin.ts";
import { FileError } from "../workspace/files.ts";
import { sayChanged } from "./news.ts";
import { openQuestion } from "./questions.ts";
import { largestFile } from "./taken-in.ts";
import { inside, workFiles } from "./workfiles.ts";

export const fileUpload: UploadRoute = {
  path: "/api/workspace-file", id: "workspaceFile", result: SavedFile, query: ["workspace", "path"], access: "change",
  text: "Puts a file of up to 200 MB into a workspace. Over a file that is there already only with replace=1, and while a helper works on it only with evenIfHelper=1.",
};
const statuses: Partial<Record<UserError["code"], number>> = { "not-found": 404, conflict: 409, refused: 403, unavailable: 503 };
const exists = "There is already a file with that name.";
const questions = { "acts-later": "This file can make programs run or change what the assistant is told.", helper: "A helper is working on this file." };

/** `POST /api/workspace-file`: one file, with the bytes as the body. All that can be refused is refused before they are read. `reason` says which answer is missing. */
export const fileRoute = (s: Services): Route => async (request, response, url, signedIn) => {
  if (request.method !== "POST" || url.pathname !== fileUpload.path) return false;
  const answer = (status: number, body: unknown) => { response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" }).end(JSON.stringify(body)); return true; };
  const refuse = (status: number, problem: string, reason?: string) => { if (!request.readableEnded) discard(request); return answer(status, { problem, ...(reason ? { reason } : {}) }); };
  const caller = fromOwnPageOrKey(s.config, request) ? signedIn() : undefined;
  if (!caller) return refuse(401, "Sign in first.");
  const [id, path] = [url.searchParams.get("workspace"), url.searchParams.get("path")];
  if (!id || !path || path.length > 1000) return refuse(400, "Name the file: workspace, and a path of up to 1,000 characters.");
  const says = (name: string) => url.searchParams.get(name) === "1";
  const { space } = caller;
  try {
    const question = await openQuestion(s, caller, id, [path], { evenIfHelper: says("evenIfHelper"), evenIfActsLater: says("evenIfActsLater") });
    if (question) return refuse(409, questions[question], question);
    if (!says("replace") && await s.workspaceManager.filesFor(space, id, "person").stat(inside(path))) return refuse(409, exists, "exists");
    if (Number(request.headers["content-length"]) > largestFile) return refuse(413, `${path.split("/").at(-1)} is larger than 200 MB, so it was not added.`);
    const saved = await workFiles(s).save(space, id, path, request.iterator({ destroyOnReturn: false }), { by: { who: "person", conversationId: null }, ...(says("replace") ? {} : { base: null }) });
    sayChanged(s, space, id, [path], "person");
    return answer(200, saved);
  } catch (error) {
    // Whoever sent it went away.
    if (request.destroyed && !request.complete) return true;
    if (!(error instanceof UserError)) throw error;
    if (error instanceof FileError && error.fileCode === "ECHANGED" && !says("replace")) return refuse(409, exists, "exists");
    return refuse(statuses[error.code] ?? 400, error.message);
  }
};
