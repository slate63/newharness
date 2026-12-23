import type { Params, Result } from "@newharness/protocol";
import { keepIn, mustBeOwn } from "../files/keep.ts";
import { downloadName } from "../panel/panel.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";
import { exportItem } from "./export/export-item.ts";

/** The newest version of an item as a file beside what is in a project or a workspace. */
export async function keepItem(s: Services, space: UserSpace, { to, format, ...params }: Params<"panel.keep">): Promise<Result<"panel.keep">> {
  const { conversationId, id } = params;
  const item = s.panel.get(space, conversationId, id);
  // Making the file can take a minute, which nobody should wait for in vain.
  mustBeOwn(s, space, to);
  const { name, bytes, lost } = format === "source"
    ? { name: downloadName(item), bytes: Buffer.from(s.panel.stored(space, conversationId, id).content), lost: [] }
    : await exportItem(s, space, { ...params, format });
  return { name: await keepIn(s, space, to, name, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length)), lost };
}
