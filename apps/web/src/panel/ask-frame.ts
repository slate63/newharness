import { RequestError } from "../protocol-client.ts";
import { strings } from "../strings.ts";
import { type FrameMessage, type FrameRequest, type Made, mostDiagrams, readFrameMessage } from "./frame-message.ts";

export type { Made } from "./frame-message.ts";

const longestWait = 30_000;
const mostBytes = { picture: 8 * 1024 * 1024, text: 50 * 1024 * 1024 };
const longestSide = 4000;
/** Of all pictures together, as base64. The connection to the server takes 4 MB in one message. */
const mostCharacters = 2_500_000;

const notMade = (): RequestError => new RequestError("invalid", strings.items.download.notMade);

const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** By its first bytes. Nothing here ever draws it. */
function isPicture(file: ArrayBuffer): boolean {
  if (file.byteLength < 33 || file.byteLength > mostBytes.picture) return false;
  const view = new DataView(file);
  const fits = (side: number): boolean => side > 0 && side <= longestSide;
  return signature.every((byte, at) => view.getUint8(at) === byte) && view.getUint32(12) === 0x49484452 && fits(view.getUint32(16)) && fits(view.getUint32(20));
}
const isText = (file: ArrayBuffer, beginning: string): boolean =>
  file.byteLength <= mostBytes.text && new TextDecoder().decode(file.slice(0, beginning.length)).toLowerCase() === beginning;

/** What the frame made was drawn from text that a model or a stranger wrote, so it is believed in nothing. */
function isAsAsked(what: Made, files: ArrayBuffer[]): boolean {
  if (what === "diagrams") return files.length <= mostDiagrams && files.every((file) => file.byteLength === 0 || isPicture(file));
  const [file, ...more] = files;
  if (!file || more.length > 0) return false;
  return what === "png" ? isPicture(file) : isText(file, what === "svg" ? "<svg" : "<!doctype html>");
}

/** Waits for the first message of this frame that `read` takes. What `read` throws ends the waiting too. */
export function heardFrom<T>(frame: HTMLIFrameElement, read: (message: FrameMessage) => T | undefined, patience: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const end = (): void => { clearTimeout(timer); removeEventListener("message", listen); };
    const timer = setTimeout(() => { end(); reject(notMade()); }, patience);
    const listen = (event: MessageEvent): void => {
      if (event.source === null || event.source !== frame.contentWindow) return;
      const message = readFrameMessage(event.data);
      if (!message) return;
      try {
        const found = read(message);
        if (found === undefined) return;
        resolve(found);
      } catch (error) {
        reject(error);
      }
      end();
    };
    addEventListener("message", listen);
  });
}

let count = 0;

/** Lets an isolated frame make files of the item it holds. One file, and for `diagrams` one for each, empty where a diagram could not be drawn. */
export function askFrame(frame: HTMLIFrameElement, what: Made, patience = longestWait): Promise<ArrayBuffer[]> {
  const request = `make-${++count}`;
  const answer = heardFrom(frame, (message) => {
    if (!("request" in message) || message.request !== request) return undefined;
    // The words of the frame are not passed on.
    if (message.type !== "made" || !isAsAsked(what, message.files)) throw notMade();
    return message.files;
  }, patience);
  // The frame has no origin that could be named here. It is told nothing but what to make.
  frame.contentWindow?.postMessage({ type: "make", request, what } satisfies FrameRequest, "*");
  return answer;
}

function base64(file: ArrayBuffer): string {
  const bytes = new Uint8Array(file);
  let text = "";
  // More at once would be too many arguments for one call.
  for (let at = 0; at < bytes.length; at += 0x8000) text += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return btoa(text);
}

/** Pictures as the server takes them. One for which there is no room becomes empty, so the server writes that diagram as its source and says so. */
export function asBase64(files: ArrayBuffer[]): string[] {
  let room = mostCharacters;
  return files.map((file) => {
    const text = base64(file);
    if (text.length > room) return "";
    room -= text.length;
    return text;
  });
}
