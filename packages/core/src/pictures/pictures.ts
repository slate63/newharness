import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Attachment, MadeFile, Picture } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import { type MadeFiles, viewOfMade } from "../files/made.ts";
import { rootOf } from "../online/root.ts";
import type { UserSpace } from "../users/space.ts";

/*
 * The smaller copies of pictures that a model is shown in place of the originals. The browser of the person makes them, because the server never
 * decodes a picture. A copy lies in the folder of its conversation, named after the file it belongs to, and what is known of it stands with that file.
 */

/** What a copy may be at most. */
export const viewLimits = { bytes: 3_000_000, side: 1568 } as const;
const extensions: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg" };
export const isPlain = ({ mediaType }: Picture): boolean => mediaType in extensions;
const drawing = "image/svg+xml";
/** Above this a picture is heavy, however few points it has. */
const heavy = 1_500_000;
const shortWindow = 64_000;

/** Photos of phones. Few browsers and no part of the server can look into them. */
const isPhonePhoto = (name: string): boolean => /\.hei[cf]$/i.test(name);
/** Whether a copy can stand for this file. A drawing goes to the model as the text it is. */
const mayHaveView = ({ name, mediaType, picture }: Pick<Attachment, "name" | "mediaType" | "picture">): boolean =>
  (picture ? picture.mediaType !== drawing : isPhonePhoto(name) || mediaType.startsWith("image/"));
/** The longest side of the copy that a model with this window is to be shown of the picture, or undefined when the original will do. */
export function wantedSide({ name, picture, bytes }: Pick<Attachment, "name" | "picture" | "bytes">, window: number): number | undefined {
  const side = window < shortWindow ? 1024 : viewLimits.side;
  const wanted = picture ? picture.mediaType !== drawing && (Math.max(picture.width, picture.height) > side || bytes > heavy || !isPlain(picture) || isPhonePhoto(name)) : isPhonePhoto(name);
  return wanted ? side : undefined;
}

export const viewPath = (space: UserSpace, conversationId: string, id: string, { mediaType }: Picture): string => join(space.conversationFolder(conversationId), "views", `${id}.${extensions[mediaType]}`);
/** The smaller copy of an attachment or a made file, if there is one. */
export function viewOf(space: UserSpace, conversationId: string, id: string): { path: string; picture: Picture } | undefined {
  const attached = space.storeFor(conversationId).attachments(conversationId).find((each) => each.id === id);
  const picture = attached ? attached.view : viewOfMade(space, conversationId, id);
  return picture && { path: viewPath(space, attached ? conversationId : rootOf(space, conversationId), id, picture), picture };
}

/** Stores a copy. The first one stays, because the model may have been told of it. Nothing may be awaited between this and noting it with the file. */
export function keepView(space: UserSpace, conversationId: string, file: Pick<Attachment, "id" | "name" | "mediaType" | "picture">, bytes: Buffer, picture: Picture): void {
  if (!mayHaveView(file)) throw new UserError("invalid", "This file is not a picture that a smaller copy can stand for.");
  if (viewOf(space, conversationId, file.id)) throw new UserError("conflict", "There is a smaller copy of this picture already.");
  const path = viewPath(space, conversationId, file.id, picture);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, bytes);
}

/** Pictures that a conversation made or was given by a tool, as the model is shown them. */
export class Pictures {
  readonly #made: MadeFiles;
  constructor(made: MadeFiles) { this.#made = made; }

  /** Takes the smaller copy of a made file. */
  keepView(space: UserSpace, conversationId: string, fileId: string, bytes: Buffer, picture: Picture): MadeFile {
    const file = this.#made.get(space, conversationId, fileId);
    keepView(space, file.conversationId, file, bytes, picture);
    return this.#made.noteView(space, conversationId, fileId, picture);
  }
}
