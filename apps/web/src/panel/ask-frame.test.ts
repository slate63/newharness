import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { drawnPng, png } from "../../../../tests/fixtures/pictures.ts";
import { asBase64, askFrame, type Made } from "./ask-frame.ts";
import type { FrameRequest } from "./frame-message.ts";

const bytesOf = (from: Buffer | string): ArrayBuffer => new Uint8Array(Buffer.from(from)).buffer;
const small = bytesOf(drawnPng(20, 10));

let page: EventTarget;
beforeEach(() => {
  page = new EventTarget();
  vi.stubGlobal("addEventListener", page.addEventListener.bind(page));
  vi.stubGlobal("removeEventListener", page.removeEventListener.bind(page));
});
afterEach(() => { vi.unstubAllGlobals(); });

/** A frame that says these things when it is asked. */
function frameThat(answers: (request: string) => { data: unknown; source?: unknown }[]) {
  const inside = {
    postMessage: (sent: FrameRequest) => {
      for (const { data, source = inside } of answers(sent.request)) page.dispatchEvent(Object.assign(new Event("message"), { data, source }));
    },
  };
  return { contentWindow: inside } as unknown as HTMLIFrameElement;
}
const answers = (what: Made, ...files: unknown[]) => askFrame(frameThat((request) => [{ data: { type: "made", request, files } }]), what, 50);
const refused = "This could not be made. Choose another kind of file.";

it("takes what was asked for, from the frame that was asked", async () => {
  expect(await answers("png", small)).toEqual([small]);
  const other = bytesOf(drawnPng(5, 5));
  const frame = frameThat((request) => [
    { data: { type: "made", request: "another", files: [other] } }, { data: { type: "made", request, files: [other] }, source: {} }, { data: { type: "problem", message: "Not of this.", request: "another" } },
    { data: { type: "ready" } }, { data: { type: "made", request, files: [small] } },
  ]);
  expect(await askFrame(frame, "png", 50)).toEqual([small]);
});

it("waits only so long for an answer with the right request", async () => {
  await expect(askFrame(frameThat(() => [{ data: { type: "made", request: "another", files: [small] } }]), "png", 20)).rejects.toThrow(refused);
  await expect(askFrame(frameThat(() => []), "png", 20)).rejects.toThrow(refused);
  await expect(askFrame(frameThat((request) => [{ data: { type: "problem", message: "<b>Words of the frame</b>", request } }]), "png", 5000)).rejects.toThrow(refused);
});

it("refuses a picture that is none, or is too large", async () => {
  const heavy = new Uint8Array(9 * 1024 * 1024);
  heavy.set(new Uint8Array(small));
  const wrong: unknown[][] = [
    [], [small, small], [bytesOf("<svg/>")], [new ArrayBuffer(0)], [small.slice(0, 20)], [heavy.buffer], [bytesOf(png(4001, 10))], [bytesOf(png(10, 4001))], [bytesOf(png(0, 10))], ["iVBORw0KGgo="], [new Uint8Array(small)],
  ];
  for (const files of wrong) await expect(answers("png", ...files), String(files)).rejects.toThrow(refused);
});

it("takes an empty file only for a diagram that could not be drawn, and at most 40 diagrams", async () => {
  const none = new ArrayBuffer(0);
  expect(await answers("diagrams")).toEqual([]);
  expect(await answers("diagrams", small, none)).toEqual([small, none]);
  await expect(answers("diagrams", small, bytesOf("GIF89a"))).rejects.toThrow(refused);
  await expect(answers("diagrams", ...Array.from({ length: 41 }, () => none))).rejects.toThrow(refused);
});

it("takes a drawing and a web page only when they begin like one", async () => {
  const svg = bytesOf('<svg xmlns="http://www.w3.org/2000/svg"/>'), html = bytesOf("<!doctype html><title>Plan</title>");
  expect(await answers("svg", svg)).toEqual([svg]);
  expect(await answers("page", html)).toEqual([html]);
  for (const [what, file] of [["svg", html], ["page", svg], ["svg", small], ["page", new ArrayBuffer(0)]] as const) await expect(answers(what, file)).rejects.toThrow(refused);
});

it("sends pictures to the server as long as there is room in one message", () => {
  const large = new ArrayBuffer(1_500_000);
  expect(asBase64([small, new ArrayBuffer(0)])).toEqual([Buffer.from(small).toString("base64"), ""]);
  expect(asBase64([large, large, small]).map(({ length }) => length)).toEqual([2_000_000, 0, Buffer.from(small).toString("base64").length]);
});
