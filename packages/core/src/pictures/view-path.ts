import { join } from "node:path";
import type { Picture } from "@newharness/protocol";
import type { UserSpace } from "../users/space.ts";

const extensions: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg" };
/** Whether every model program takes this kind of picture. */
export const isPlain = ({ mediaType }: Pick<Picture, "mediaType">): boolean => mediaType in extensions;
/** Where the smaller copy of a file lies, in the folder of its conversation. */
export const viewPath = (space: UserSpace, conversationId: string, id: string, { mediaType }: Picture): string => join(space.conversationFolder(conversationId), "views", `${id}.${extensions[mediaType]}`);
