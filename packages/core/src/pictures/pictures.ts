import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { type Attachment, type ConversationEvent, type MadeFile, type Picture, pictureLimits } from "@newharness/protocol";
import { leftOutOf, type PicturePart } from "../conversation/render.ts";
import type { EventOf } from "../conversation/store.ts";
import { notFound, UserError } from "../errors.ts";
import { keptPicture, type KeptPicture, type MadeFiles, modelName } from "../files/made.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { isPlain, viewPath } from "./view-path.ts";

/*
 * The smaller copies of pictures that a model is shown in place of the originals. The browser of the person makes them, because the server never
 * decodes a picture. A copy lies in the folder of its conversation, named after the file it belongs to, and what is known of it stands with that file.
 */

/** What a copy may be at most. */
export const viewLimits = { bytes: 3_000_000, side: 1568 } as const;
const drawing = "image/svg+xml";
/** Above this a picture is heavy, however few points it has. */
const heavy = 1_500_000;
const shortWindow = 64_000;
/** The longest side of a copy for a model with this window. */
const sideFor = (window: number): number => (window < shortWindow ? 1024 : viewLimits.side);
/** Up to here a picture that a tool gives goes to the model as it is. */
const asItIs = { points: 4_000_000, bytes: 3_000_000 };
/** Pictures that results show the model in one step, whichever tools gave them. */
const mostInStep = 4;
/** How long the pages that are open have for a copy. */
const copyMs = 10_000;
/** So many conversations are remembered with what the model was given in their newest step. The history says it of the others. */
const stepsKept = 100;

/** Photos of phones. Few browsers and no part of the server can look into them. */
const isPhonePhoto = (name: string): boolean => /\.hei[cf]$/i.test(name);
/** Whether a copy can stand for this file. A drawing goes to the model as the text it is. */
const mayHaveView = ({ name, mediaType, picture }: Pick<Attachment, "name" | "mediaType" | "picture">): boolean =>
  (picture ? picture.mediaType !== drawing : isPhonePhoto(name) || mediaType.startsWith("image/"));
/** The longest side of the copy that a model with this window is to be shown of the picture, or undefined when the original will do. */
export function wantedSide({ name, picture, bytes }: Pick<Attachment, "name" | "picture" | "bytes">, window: number): number | undefined {
  const side = sideFor(window);
  const wanted = picture ? picture.mediaType !== drawing && (Math.max(picture.width, picture.height) > side || bytes > heavy || !isPlain(picture) || isPhonePhoto(name)) : isPhonePhoto(name);
  return wanted ? side : undefined;
}

/** The smaller copy of an attachment or a made file, if there is one. */
export function viewOf(space: UserSpace, conversationId: string, id: string): { path: string; picture: Picture } | undefined {
  const attached = space.storeFor(conversationId).attachments(conversationId).find((each) => each.id === id);
  if (attached) return attached.view && { path: viewPath(space, conversationId, id, attached.view), picture: attached.view };
  return keptPicture(space, conversationId, id)?.view;
}

/** Stores a copy. The first one stays, because the model may have been told of it. Nothing may be awaited between this and noting it with the file. */
export function keepView(space: UserSpace, conversationId: string, file: Pick<Attachment, "id" | "name" | "mediaType" | "picture">, bytes: Buffer, picture: Picture): void {
  if (!mayHaveView(file)) throw new UserError("invalid", "This file is not a picture that a smaller copy can stand for.");
  if (viewOf(space, conversationId, file.id)) throw new UserError("conflict", "There is a smaller copy of this picture already.");
  const path = viewPath(space, conversationId, file.id, picture);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, bytes);
}

/** The ids of the files that a result shows the model. Undefined for a result that had no picture for it. */
export function toModelOf(event: ConversationEvent): string[] | undefined {
  if (event.kind !== "tool") return undefined;
  const { toModel } = (event.body.detail ?? {}) as { toModel?: unknown };
  return Array.isArray(toModel) ? toModel.filter((id) => typeof id === "string") : undefined;
}
/** The pictures of a result that the model is shown, in order. Which ones was decided when the tool ended, and neither they nor their copies change afterwards. */
export function partsOf(space: UserSpace, event: EventOf<"tool">): PicturePart[] {
  return (toModelOf(event) ?? []).flatMap((id): PicturePart[] => {
    const kept = keptPicture(space, event.conversationId, id);
    const shown = kept?.view ?? (kept?.picture && { path: kept.path, picture: kept.picture });
    return kept && shown ? [{ type: "picture", id, name: kept.name, path: shown.path, mediaType: shown.picture.mediaType, width: shown.picture.width, height: shown.picture.height }] : [];
  });
}

/** `width` and `height` are those of what the model is shown, which can be a smaller copy. `text` says to the model why it is shown nothing. */
export type ForModel = { ok: true; width: number; height: number } | { ok: false; text: string };

const sizeOf = ({ width, height }: Picture): string => `${width} × ${height}`;

/** Pictures that a conversation made or was given by a tool, as the model is shown them. */
export class Pictures {
  readonly #made: MadeFiles;
  #services: Pick<Services, "bus" | "connectors"> | undefined;
  /** What was asked for in the newest step of a conversation, by the id of the file. Only what the model is shown stays. */
  readonly #steps = new Map<string, { step: string; asked: Map<string, Promise<ForModel>> }>();
  /** Who waits for the copy of a file. */
  readonly #waiting = new Map<string, Set<() => void>>();
  constructor(made: MadeFiles) { this.#made = made; }

  connect(services: Pick<Services, "bus" | "connectors">): void { this.#services = services; }
  get #connected() { if (!this.#services) throw new Error("The store of pictures is not connected."); return this.#services; }

  /**
   * Whether the model is shown this kept file in this step. A tool that gets a yes writes the id into `detail.toModel` of its result.
   * `conversationId` is the one at work, also when it is a helper. Asked twice in a step, a file gets the same answer.
   */
  async forModel(space: UserSpace, conversationId: string, fileId: string, signal: AbortSignal): Promise<ForModel> {
    const held = this.#held(space, conversationId, fileId);
    if (held) return held;
    const said = await this.#offer(space, conversationId, fileId, signal);
    // A smaller copy can take a while, and the person can switch it off meanwhile.
    return (said.ok && this.#held(space, conversationId, fileId)) || said;
  }
  /** What is said of a picture from an MCP server whose pictures the person keeps from the model. Asked here, so that no tool can get past it. */
  #held(space: UserSpace, conversationId: string, fileId: string): ForModel | undefined {
    const { name = "", from = [] } = keptPicture(space, conversationId, fileId) ?? {};
    if (from.every((id) => this.#connected.connectors.showsPictures(space.id, id))) return undefined;
    return { ok: false, text: `${modelName(name)} came from an MCP server whose pictures are not shown to you. The user can see it in the chat, and can attach it to a message.` };
  }
  async #offer(space: UserSpace, conversationId: string, fileId: string, signal: AbortSignal): Promise<ForModel> {
    const kept = keptPicture(space, conversationId, fileId);
    if (!kept) throw notFound("file");
    const name = modelName(kept.name);
    const { picture } = kept;
    if (!picture || picture.mediaType === drawing) return { ok: false, text: `${name} cannot be read as a picture.` };
    const store = space.storeFor(conversationId);
    const path = store.path(conversationId);
    const prefix = path.findLast((event) => event.kind === "prefix");
    const begun = prefix && store.prefix(prefix.id);
    if (begun?.vision !== true) return { ok: false, text: `${name} is a picture (${sizeOf(picture)}). You cannot see pictures. The user can see it in the chat.` };
    if (leftOutOf(path).has(fileId)) return { ok: false, text: `The model program did not accept ${name}, so you cannot be shown it.` };

    const at = path.findLastIndex((event) => event.kind === "assistant");
    const asked = this.#askedIn(conversationId, path[at]?.id ?? "");
    const same = asked.get(fileId);
    if (same) return same;
    const given = new Set([...asked.keys(), ...path.slice(at + 1).flatMap((event) => toModelOf(event) ?? [])]);
    if (!given.has(fileId) && given.size >= mostInStep) return { ok: false, text: `${mostInStep} pictures are shown at once already. Look at ${name} in your next step.` };
    // Its place is taken from here on, also while a copy is waited for.
    const answer = this.#decide(space, conversationId, { ...kept, picture }, sideFor(begun.window), signal);
    asked.set(fileId, answer);
    const forget = () => { if (asked.get(fileId) === answer) asked.delete(fileId); };
    try {
      const said = await answer;
      if (!said.ok) forget();
      return said;
    } catch (error) { forget(); throw error; }
  }
  #askedIn(conversationId: string, step: string): Map<string, Promise<ForModel>> {
    const known = this.#steps.get(conversationId);
    const asked = known?.step === step ? known.asked : new Map<string, Promise<ForModel>>();
    // At the end, so that the one used longest ago goes first.
    this.#steps.delete(conversationId);
    this.#steps.set(conversationId, { step, asked });
    for (const oldest of this.#steps.keys()) if (this.#steps.size > stepsKept) this.#steps.delete(oldest);
    return asked;
  }
  async #decide(space: UserSpace, conversationId: string, { id, root, name, bytes, picture, view }: KeptPicture & { picture: Picture }, side: number, signal: AbortSignal): Promise<ForModel> {
    if (view) return { ok: true, width: view.picture.width, height: view.picture.height };
    const points = picture.width * picture.height;
    if (isPlain(picture) && points <= asItIs.points && bytes <= asItIs.bytes) {
      this.#made.noteGiven(space, conversationId, id);
      return { ok: true, width: picture.width, height: picture.height };
    }
    // Beyond these no browser draws it.
    if (points <= pictureLimits.points && bytes <= pictureLimits.bytes) {
      await this.#copyMade(space, root, id, side, signal);
      const copy = keptPicture(space, conversationId, id)?.view?.picture;
      if (copy) return { ok: true, width: copy.width, height: copy.height };
    }
    const said = modelName(name);
    if (points > asItIs.points) return { ok: false, text: `${said} is too large to look at: ${sizeOf(picture)}. The limit is 4 million points.` };
    if (bytes > asItIs.bytes) return { ok: false, text: `${said} is too large to look at: ${(bytes / 1_000_000).toFixed(1)} MB. The limit is 3 MB.` };
    return { ok: false, text: `${said} cannot be shown to you: it is neither PNG nor JPEG.` };
  }
  /** Asks the pages that have the conversation open for a smaller copy. Ends when there is one, or after a while without. */
  #copyMade(space: UserSpace, root: string, fileId: string, side: number, signal: AbortSignal): Promise<void> {
    const { bus } = this.#connected;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const stopped = () => reject(new Error("Stopped."));
    if (signal.aborted) stopped();
    const waiting = this.#waiting.get(fileId) ?? new Set();
    this.#waiting.set(fileId, waiting.add(resolve));
    signal.addEventListener("abort", stopped, { once: true });
    const timer = setTimeout(resolve, copyMs);
    if (!signal.aborted) bus.toOpen(space.id, root, { type: "picture.wanted", conversationId: root, fileId, side });
    return promise.finally(() => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stopped);
      waiting.delete(resolve);
      if (!waiting.size && this.#waiting.get(fileId) === waiting) this.#waiting.delete(fileId);
    });
  }

  /** Takes the smaller copy of a made file. Not once the model was given the file as it is, because what it was sent never changes. */
  keepView(space: UserSpace, conversationId: string, fileId: string, bytes: Buffer, picture: Picture): MadeFile {
    const file = this.#made.get(space, conversationId, fileId);
    if (keptPicture(space, conversationId, fileId)?.given) throw new UserError("conflict", "The model was shown this picture already.");
    keepView(space, file.conversationId, file, bytes, picture);
    const noted = this.#made.noteView(space, conversationId, fileId, picture);
    for (const ready of this.#waiting.get(fileId) ?? []) ready();
    return noted;
  }
}
