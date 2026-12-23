import { pickFiles } from "../host.ts";
import { photoCopy } from "../pictures/smaller.ts";
import { addSources } from "../state/drafts.ts";
import { onLeft, session } from "../state/session.ts";
import { createStore } from "../state/store.ts";

/** Points on the longest side. More would only take longer to send. */
const longestSide = 2048;

/** Opens the camera. Null when the person took no photo. Call it straight from a click, or the browser refuses. */
export const takePhoto = async (): Promise<File | null> => (await pickFiles({ camera: true }))[0] ?? null;

/** Draws a photo again, which leaves behind what the camera noted in the file, such as the place. Where this browser cannot, `file` is the photo as it was, with all that is in it. */
export async function redraw(file: File): Promise<{ file: File; cleaned: boolean }> {
  const copy = await photoCopy(file, longestSide);
  return copy ? { file: new File([copy], photoName(new Date()), { type: copy.type }), cleaned: true } : { file, cleaned: false };
}

/** By the clock of this device. */
function photoName(at: Date): string {
  const two = (value: number) => String(value).padStart(2, "0");
  return `Photo ${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}.${two(at.getMinutes())}.jpg`;
}

/** The photo that is being drawn again, by the draft it goes to. The message waits for it, or it would leave without the photo. */
export const comingPhotos = createStore<Record<string, File>>({});
onLeft(() => comingPhotos.set({}));

export async function attachPhoto(draftId: string): Promise<void> {
  const taken = await takePhoto();
  if (!taken || session.get().phase === "signed-out") return;
  comingPhotos.set((all) => ({ ...all, [draftId]: taken }));
  const { file, cleaned } = await redraw(taken);
  // Whoever signed out meanwhile leaves no photo behind for the next one at this page.
  if (comingPhotos.get()[draftId] !== taken) return;
  comingPhotos.set(({ [draftId]: _, ...others }) => others);
  addSources(draftId, [{ name: file.name, source: { type: "file", file }, keepsPlace: !cleaned }]);
}
