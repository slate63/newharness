import { Attachment, MadeFile } from "@newharness/protocol";
import { z } from "zod";
import { UserError } from "../errors.ts";
import type { UploadRoute } from "../feature.ts";
import { takeBody } from "../server/body.ts";
import type { Route } from "../server/http.ts";
import type { Services } from "../server/services.ts";
import { fromOwnPageOrKey } from "../web/origin.ts";
import { pictureOf } from "./header.ts";
import { viewLimits } from "./pictures.ts";
import { isPlain } from "./view-path.ts";

export const viewUpload: UploadRoute = {
  path: "/api/picture-view", id: "pictureView", result: z.union([Attachment, MadeFile]), query: ["conversation"], access: "change",
  text: "Takes a smaller copy of a picture, PNG or JPEG, for the model. Name the picture with attachment or file as well.",
};

const statuses: Partial<Record<UserError["code"], number>> = { "not-found": 404, conflict: 409 };

/** `POST /api/picture-view`: the smaller copy of a picture, made by the browser of its owner. */
export const viewRoute = (s: Services): Route => async (request, response, url, signedIn) => {
  if (request.method !== "POST" || url.pathname !== viewUpload.path) return false;
  const answer = (status: number, body: unknown) => { response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" }).end(JSON.stringify(body)); return true; };
  const refuse = (status: number, problem: string) => answer(status, { problem });
  const caller = fromOwnPageOrKey(s.config, request) ? signedIn() : undefined;
  if (!caller) return refuse(401, "Sign in first.");
  const { space } = caller;
  const [conversation, attachment, file] = ["conversation", "attachment", "file"].map((name) => url.searchParams.get(name));
  if (!conversation || !(attachment || file)) return refuse(400, "Name the picture: conversation with attachment or file.");
  try {
    // Looked up once before anything is taken in, and once more when it is there.
    if (attachment) space.storeFor(conversation).attachment(conversation, attachment); else s.spaces.made.get(space, conversation, file as string);
    const bytes = await takeBody(request, viewLimits.bytes);
    if (!bytes) return refuse(413, "A smaller copy can have up to 3 MB.");
    const picture = pictureOf(bytes);
    if (!picture || !isPlain(picture)) return refuse(415, "A smaller copy is a PNG or a JPEG.");
    if (Math.max(picture.width, picture.height) > viewLimits.side) return refuse(413, `A smaller copy can have up to ${viewLimits.side.toLocaleString("en-US")} points on its longest side.`);
    return answer(200, attachment ? s.attachments.keepView(space, conversation, attachment, bytes, picture) : s.spaces.pictures.keepView(space, conversation, file as string, bytes, picture));
  } catch (error) {
    if (!(error instanceof UserError)) throw error;
    return refuse(statuses[error.code] ?? 400, error.message);
  }
};
