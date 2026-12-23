/** The parts used here of a library that comes without types. */
declare module "yazl" {
  import type { EventEmitter } from "node:events";
  import type { PassThrough, Readable } from "node:stream";
  type Options = { mtime?: Date; mode?: number; compress?: boolean; forceZip64Format?: boolean };
  export class ZipFile extends EventEmitter {
    readonly outputStream: PassThrough;
    /** Not described by the library: everything added so far, which it searches from the beginning after each entry. */
    entries: { state: number; getCentralDirectoryRecord(): Buffer }[];
    addReadStream(stream: Readable, path: string, options: Options): void;
    addEmptyDirectory(path: string, options: Pick<Options, "mtime">): void;
    end(): void;
  }
}
