/** What the proof and the program it tries say to each other: 4 bytes length of all that follows, 4 bytes length of the JSON, the JSON, then raw bytes. */
export type Target = { port: number; socket: string; parent: number; folder: string };
export type Side = "javascript" | "python";
export type ToInside =
  | { type: "try"; side: Side; code: string; target: Target }
  /** `packages` are asked for and unpacked, and `files` asked for in parts, before the script runs. */
  | { type: "python"; script: string; packages: string[]; files: { path: string; bytes: number }[] }
  | { type: "shell"; command: string }
  | { type: "answer" };
export type FromInside =
  | { type: "ready"; version: string }
  | { type: "ask"; what: "file" | "package"; name: string; from: number; length: number }
  | { type: "done"; ok: boolean; output: string };

export const partBytes = 8 * 1024 * 1024;

export function encode(message: ToInside | FromInside, bytes: Uint8Array = new Uint8Array()): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(message));
  const whole = new Uint8Array(8 + json.length + bytes.length);
  const view = new DataView(whole.buffer);
  view.setUint32(0, 4 + json.length + bytes.length);
  view.setUint32(4, json.length);
  whole.set(json, 8);
  whole.set(bytes, 8 + json.length);
  return whole;
}

/** `body` is everything after the first length. */
export function decode<Message extends ToInside | FromInside>(body: Uint8Array): { message: Message; bytes: Uint8Array } {
  const length = new DataView(body.buffer, body.byteOffset).getUint32(0);
  return { message: JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + length))) as Message, bytes: body.subarray(4 + length) };
}
