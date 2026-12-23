import { exportsOf, type Params } from "@newharness/protocol";
import { UserError } from "../../errors.ts";
import { pictureOf } from "../../pictures/header.ts";
import type { Services } from "../../server/services.ts";
import { today } from "../../storage/settings.ts";
import type { UserSpace } from "../../users/space.ts";
import { type Exported, runExport } from "./run-export.ts";
import { madeFormats } from "./writers.ts";

const longestSide = 4000;
/** Of all pictures together, as base64. The socket takes 4 MB in one message. */
const mostCharacters = 2_500_000;

/** The pictures come from a frame in which a model's text was drawn, so they are looked at before anything reads them. */
function readPictures(sent: string[]): Uint8Array[] {
  if (sent.reduce((sum, { length }) => sum + length, 0) > mostCharacters) throw new UserError("invalid", "The diagrams are too large together.");
  return sent.map((text) => {
    if (text === "") return new Uint8Array(0);
    const bytes = Buffer.from(text, "base64");
    const picture = pictureOf(bytes);
    if (picture?.mediaType !== "image/png" || picture.width > longestSide || picture.height > longestSide) throw new UserError("invalid", `A diagram has to be a PNG picture of at most ${longestSide} by ${longestSide} points.`);
    return bytes;
  });
}

/** One item of this person as a file. */
export async function exportItem(s: Pick<Services, "panel" | "config">, space: UserSpace, { conversationId, id, version, format, paper = "a4", pictures = [] }: Params<"panel.export">): Promise<Exported> {
  const { type, title, language } = s.panel.get(space, conversationId, id);
  if (!exportsOf[type].includes(format) || !madeFormats.includes(format)) throw new UserError("invalid", "This item cannot be made into that kind of file.");
  const { content } = s.panel.content(space, conversationId, id, version);
  return runExport({ type, title, language, content, format, paper, pictures: readPictures(pictures), today: today(space).date }, s.config.log);
}
