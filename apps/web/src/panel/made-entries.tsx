import { fileName } from "@newharness/documents";
import { saveBytes, useHostBlock } from "../host.ts";
import { useServerBlock } from "../ui/button.tsx";
import { MenuItem } from "../ui/popover.tsx";
import type { EntryProps } from "./download-menu.tsx";
import type { Made } from "./frame-message.ts";
import { makeInFrame } from "./hidden-frame.ts";

/** A kind of file that the isolated frame makes from what it draws. */
function madeEntry(what: Exclude<Made, "diagrams">, ending: string, mediaType: string) {
  return function MadeEntry({ item, params, name, start }: EntryProps) {
    const away = useServerBlock();
    const noSaving = useHostBlock("save-file");
    const save = async (): Promise<void> => {
      for (const file of await makeInFrame(params, what)) saveBytes(fileName(item.title, ending), mediaType, file);
    };
    return <MenuItem blocked={away ?? noSaving} onSelect={() => start(save)}>{name}</MenuItem>;
  };
}

// A browser that opens a file instead of saving it would show it at this app's own address. It does not do that with a kind it cannot show.
const unnamed = "application/octet-stream";
export const PngEntry = madeEntry("png", "png", "image/png");
export const SvgEntry = madeEntry("svg", "svg", unnamed);
export const PageEntry = madeEntry("page", "html", unnamed);
