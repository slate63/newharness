import { isUtf8 } from "node:buffer";

/** One thing that an archive names, as the archive says it. Nothing of it is checked yet. */
export type Found = {
  name: string;
  /** `other`: a device, a pipe, a hard link and whatever else is no file, folder or link. */
  kind: "file" | "folder" | "link" | "other";
  executable: boolean;
  /** Where a link leads. Undefined when it says too much to be read. */
  target?: string;
  /** Of a file. It may be left unread, but not be read later than the next thing is asked for. */
  content: () => AsyncIterable<Buffer>;
};
export type Why = "outside" | "name" | "entries" | "bytes" | "record" | "password" | "method" | "damaged" | "full";
/** Why the whole archive is refused. `name` is the one it is about. */
export class Wrong extends Error {
  readonly why: Why;
  readonly entry: string;
  constructor(why: Why, entry = "") { super(why); this.why = why; this.entry = entry; }
}
export const damaged = (): Wrong => new Wrong("damaged");

/** A path or the target of a link is refused when it is longer, in bytes. */
export const longestName = 1000;
/** Old programs write no UTF-8. Read letter by letter, two different names stay different. */
export const asText = (bytes: Buffer): string => bytes.toString(isUtf8(bytes) ? "utf8" : "latin1");
