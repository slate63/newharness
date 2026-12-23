import { pictureLimits } from "@newharness/protocol";

/** A copy that is lighter than this stays a PNG, which keeps letters and lines sharp. */
const lightest = 1_000_000;
const jpegQuality = 0.85;

/**
 * A smaller copy of a picture for the model, at most `side` points on its longest side: upright as it is seen, and without what a camera noted in the
 * file, such as the place. Null when this browser cannot make one, and then the original stays.
 */
export const smallerCopy = (file: Blob, side: number): Promise<Blob | null> => redrawn(file, side, async (canvas, pen) => {
  const sharp = await pack(canvas, "image/png");
  return !sharp || sharp.size < lightest ? sharp : asJpeg(canvas, pen);
});
/** The same for a photo that the person has just taken, which is always a JPEG. */
export const photoCopy = (file: Blob, side: number): Promise<Blob | null> => redrawn(file, side, asJpeg);

type Keep = (canvas: HTMLCanvasElement, pen: CanvasRenderingContext2D) => Promise<Blob | null>;
async function redrawn(file: Blob, side: number, keep: Keep): Promise<Blob | null> {
  if (file.size > pictureLimits.bytes || !drawsTrue()) return null;
  const address = URL.createObjectURL(file);
  const canvas = document.createElement("canvas");
  try {
    const picture = await load(address);
    const [width, height] = [picture.naturalWidth, picture.naturalHeight];
    // Only its size is known until it is drawn, and drawing is what takes the memory.
    if (!width || !height || width * height > pictureLimits.points) return null;
    const share = Math.min(1, side / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * share));
    canvas.height = Math.max(1, Math.round(height * share));
    const pen = canvas.getContext("2d");
    if (!pen) return null;
    pen.imageSmoothingQuality = "high";
    pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
    return await keep(canvas, pen);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(address);
    // Safari holds on to the memory of a canvas for longer otherwise.
    canvas.width = canvas.height = 0;
  }
}

const asJpeg: Keep = (canvas, pen) => {
  // A JPEG has no see-through points. They would turn black.
  pen.globalCompositeOperation = "destination-over";
  pen.fillStyle = "#fff";
  pen.fillRect(0, 0, canvas.width, canvas.height);
  return pack(canvas, "image/jpeg");
};
const load = (address: string): Promise<HTMLImageElement> => new Promise((resolve, reject) => {
  const picture = new Image();
  picture.onload = () => resolve(picture);
  picture.onerror = () => reject(new Error("This browser cannot draw it."));
  picture.src = address;
});
const pack = (canvas: HTMLCanvasElement, type: string): Promise<Blob | null> => new Promise((resolve) => { canvas.toBlob(resolve, type, jpegQuality); });

/** Some browsers disturb what is drawn, so that nobody is recognised by it. Four known points show whether this one does. */
function drawsTrue(): boolean {
  const points = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [120, 130, 140]] as const;
  const canvas = document.createElement("canvas");
  canvas.width = points.length;
  canvas.height = 1;
  const pen = canvas.getContext("2d");
  if (!pen) return false;
  for (const [at, [red, green, blue]] of points.entries()) {
    pen.fillStyle = `rgb(${red}, ${green}, ${blue})`;
    pen.fillRect(at, 0, 1, 1);
  }
  const { data } = pen.getImageData(0, 0, points.length, 1);
  return points.every((point, at) => [...point, 255].every((value, index) => data[4 * at + index] === value));
}
