import { answers, encodeMessage, FromEngine, largestMessage, MessageStream, readMessage, ToEngine } from "@newharness/protocol/engine";
import { describe, expect, it } from "vitest";
import { AskError, Gone, Wire } from "./wire.ts";

const bytes = new Uint8Array([0, 255, 7]);
const head = (length: number, inner = 0) => { const made = new Uint8Array(8); const view = new DataView(made.buffer); view.setUint32(0, length); view.setUint32(4, inner); return made; };
const raw = (json: string) => { const text = new TextEncoder().encode(json); const made = new Uint8Array(8 + text.length); made.set(head(4 + text.length, text.length)); made.set(text, 8); return made; };
const readFrom = (whole: Uint8Array) => { let at = 0; return (length: number) => { if (at + length > whole.length) throw new Error("no more"); at += length; return whole.subarray(at - length, at); }; };
/** A core that gives these messages a byte at a time, and keeps what it is told. */
function core(...given: Uint8Array[]) {
  const all = new Uint8Array(given.flatMap((each) => [...each]));
  const told = new MessageStream(FromEngine);
  const heard: ReturnType<typeof told.push> = [];
  let at = 0;
  return { heard, wire: new Wire({
    read: (into) => { if (at === all.length) return 0; into[0] = all[at++] as number; return 1; },
    write: (from) => { const some = from.slice(0, 5); heard.push(...told.push(some)); return some.length; },
  }) };
}

describe("messages", () => {
  const ask = { type: "ask", what: "write", path: "/workspace/ü.txt" } as const;
  it("are put together again from single bytes, also two in one piece", () => {
    const whole = new Uint8Array([...encodeMessage(ask, bytes), ...encodeMessage({ type: "live", text: "hello" })]);
    const singly = new MessageStream(FromEngine);
    const expected = [{ message: ask, bytes }, { message: { type: "live", text: "hello" }, bytes: new Uint8Array() }];
    expect([...whole].flatMap((byte) => singly.push(new Uint8Array([byte])))).toEqual(expected);
    expect(new MessageStream(FromEngine).push(whole)).toEqual(expected);
    expect(readMessage(readFrom(whole), FromEngine)).toEqual(expected[0]);
  });
  it.each([
    ["is longer than 256 MB", head(257 * 1024 * 1024)], ["is shorter than its own lengths", head(3)], ["holds less than it says", head(6, 90).subarray(0, 10)],
    ["is no JSON", raw("{")], ["has a type that is not known", raw('{"type":"open"}')], ["asks for something that is not known", raw('{"type":"ask","what":"shell","path":"/"}')],
    ["lacks a part", raw('{"type":"ask","what":"stat"}')],
  ])("one that %s is an error", (_, message) => {
    const padded = new Uint8Array(200);
    padded.set(message);
    expect(() => new MessageStream(FromEngine).push(padded)).toThrow(/^A message/);
    expect(() => readMessage(readFrom(padded), FromEngine)).toThrow(/^A message/);
  });
  it("cannot be made too long", () => {
    const large = Object.defineProperty(new Uint8Array(), "length", { value: largestMessage });
    expect(() => encodeMessage(ask, large)).toThrow("This message is too long.");
  });
  it("keep the two sides apart", () => {
    expect(ToEngine.safeParse(ask).success).toBe(false);
    expect(FromEngine.safeParse({ type: "answer", ok: true, value: null }).success).toBe(false);
  });
});

describe("asking the core", () => {
  const ask = { type: "ask", what: "read", path: "/workspace/a" } as const;
  it("gives its answer, with the bytes", () => {
    const { wire, heard } = core(encodeMessage({ type: "answer", ok: true, value: null }, bytes));
    expect(wire.ask(ask)).toEqual({ value: null, bytes });
    expect(heard).toEqual([{ message: ask, bytes: new Uint8Array() }]);
  });
  it("gives the reason when it says no", () => {
    const { wire } = core(encodeMessage({ type: "answer", ok: false, code: "EACCES", message: "a is protected." }), encodeMessage({ type: "answer", ok: false, code: "ENOENT" }));
    expect(() => wire.ask(ask)).toThrow(expect.objectContaining({ code: "EACCES", refusal: "a is protected." }) as AskError);
    expect(() => wire.ask(ask)).toThrow("ENOENT: no such file or directory");
  });
  it("takes no answer to something else", () => {
    const answer = encodeMessage({ type: "answer", ok: true, value: { created: "yes" } });
    expect(() => core(answer).wire.ask(ask)).toThrow('This is no answer to "read".');
    expect(() => core(answer).wire.ask({ ...ask, what: "write" })).toThrow('This is no answer to "write".');
    const start = encodeMessage({ type: "start", role: "shell", command: "ls", folder: "/", environment: {}, limits: { timeMs: 1, outputBytes: 1, fileBytes: 1, steps: 1 } });
    expect(() => core(start).wire.ask(ask)).toThrow("This is no answer.");
    expect(() => core(answer).wire.ask({ type: "ask", what: "host", step: "refs", service: "upload" })).toThrow('This is no answer to "host".');
    expect(Object.keys(answers)).toHaveLength(13);
  });
  it("ends when the core is gone", () => expect(() => core().wire.ask(ask)).toThrow(Gone));
});
