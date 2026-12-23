import { call } from "../state/calls.ts";
import { asBase64, askFrame, heardFrom, type Made } from "./ask-frame.ts";

const patience = 15_000;

/**
 * Lets an item be drawn in an isolated frame of its own and gives what was made of it. The frame on the screen is not asked: it may show
 * the source, the dark colours, or a text from before the last words were typed.
 */
export async function makeInFrame(params: { conversationId: string; id: string; version?: number }, what: Made): Promise<ArrayBuffer[]> {
  const { url } = await call("panel.frame", { ...params, theme: "light" });
  const frame = document.createElement("iframe");
  frame.className = "making-frame";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.referrerPolicy = "no-referrer";
  frame.ariaHidden = "true";
  frame.inert = true;
  frame.src = `${url}#make`;
  try {
    const ready = heardFrom(frame, ({ type }) => type === "ready" || undefined, patience);
    document.body.append(frame);
    await ready;
    return await askFrame(frame, what);
  } finally {
    frame.remove();
  }
}

/** What a file that the server makes needs from the browser: Word and PowerPoint can hold a diagram only as a picture. Without one the file has its source, and the server says so. */
export async function picturesFor(params: { conversationId: string; id: string; version?: number }, format: string): Promise<{ pictures?: string[] }> {
  if (format !== "docx" && format !== "pptx") return {};
  const pictures = asBase64(await makeInFrame(params, "diagrams").catch(() => []));
  return pictures.length ? { pictures } : {};
}
