import type { Attachment } from "@newharness/protocol";
import { UserError } from "../errors.ts";
import type { StartedBy } from "../jobs/jobs.ts";
import type { Services } from "../server/services.ts";
import type { UserSpace } from "../users/space.ts";

/** One thing that came in from outside and starts work. An empty part is left out. */
export type Arrival = { event: string; title: string; author: string; address: string; text: string };

const line = (text: string) => text.replace(/\s+/g, " ").trim();
/** Stands between several things that came in. */
export const betweenArrivals = "\n\n---\n\n";
/** What the attached file says of all that came in. Others wrote it, so it never stands in the person's message. */
export const describeArrivals = (arrivals: readonly Arrival[]): string => arrivals.map(({ event, title, author, address, text }) => [
  ...([["Event", event], ["Title", title], ["Author", author], ["Address", address]] as const).flatMap(([name, value]) => (line(value) ? [`${name}: ${line(value)}`] : [])), ...(text.trim() ? ["", text.trim()] : []),
].join("\n")).join(betweenArrivals);

const fileName = "what-started-this.md";
/** Attaches what started a run to its conversation. Asked again after a restart, it gives the file that is there. */
export async function attachContent({ attachments, disk }: Services, space: UserSpace, conversationId: string, content: string | null, startedBy: StartedBy): Promise<Attachment> {
  const there = attachments.startedWith(space, conversationId);
  if (there) return there;
  // Without it the task would be done as if nothing had come in.
  if (content === null) throw new UserError("not-found", "What started it is not kept any more.");
  const bytes = Buffer.from(content.trim() ? content : "It came without any text.");
  const release = await disk.ensureRoom(space.id, bytes.length);
  try { return await attachments.add(space, conversationId, fileName, false, bytes, startedBy); } finally { release(); }
}
