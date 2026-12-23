/** Of an answer as a whole. A stream can go on for days, so there each event counts for itself. */
const largestAnswer = 64 * 1024 * 1024;
export const answerTooLarge = "The answer was too large.";

/** Counts bytes up to the end of an event, which is an empty line. A line ends with \n, \r or both. */
function eventCounter(): (chunk: Uint8Array, most: number) => boolean {
  let count = 0;
  let lineBegins = true;
  let afterReturn = false;
  return (chunk, most) => {
    for (const byte of chunk) {
      count++;
      if (byte === 10 && afterReturn) afterReturn = false;
      else if (byte === 10 || byte === 13) { if (lineBegins) count = 0; lineBegins = true; afterReturn = byte === 13; }
      else { lineBegins = false; afterReturn = false; }
      if (count > most) return true;
    }
    return false;
  };
}
function wholeCounter(): (chunk: Uint8Array, most: number) => boolean {
  let count = 0;
  return (chunk, most) => (count += chunk.length) > most;
}
/** It ends the event that was cut off and answers in the server's place. Without an answer the MCP library would ask for the same event again, and again. */
const lastEvent = new TextEncoder().encode(`\n\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: "cut-off", error: { code: -32000, message: answerTooLarge } })}\n\n`);

/**
 * The same answer, which ends once it is larger than `most` bytes. `cutOff` is told before whoever reads it notices. It is always a response of the
 * platform's own kind, because only from such a one the MCP library reads why a sign-in server refused.
 */
export function limited(response: Response, cutOff: () => void, most = largestAnswer): Response {
  const { status, statusText } = response;
  const init = { status, statusText, headers: [...response.headers] };
  if (!response.body || [204, 205, 304].includes(status)) return new Response(null, init);
  const isStream = /^\s*text\/event-stream\b/i.test(response.headers.get("content-type") ?? "");
  const isOver = isStream ? eventCounter() : wholeCounter();
  return new Response(response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform: (chunk, controller) => {
      if (!isOver(chunk, most)) return controller.enqueue(chunk);
      cutOff();
      if (!isStream) return controller.error(new Error(answerTooLarge));
      controller.enqueue(lastEvent);
      controller.terminate();
    },
  })), init);
}
