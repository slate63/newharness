import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropOld, dropShared, fromElsewhere, keepShared, keptFor, sharedCache, sortOut, takeKept, waitsFor } from "./share.ts";

const form = (fields: Record<string, string>, files: File[] = []): FormData => {
  const made = new FormData();
  for (const [name, value] of Object.entries(fields)) made.set(name, value);
  for (const file of files) made.append("files", file);
  return made;
};
const picture = (name = "cat.png", bytes = 3) => new File([new Uint8Array(bytes)], name, { type: "image/png" });
/** What is attached, with the words in it. */
const read = async (given: FormData) => {
  const sorted = sortOut(given);
  return sorted && { link: sorted.link, files: await Promise.all(sorted.files.map(async (file) => [file.name, file.type, await file.text()])) };
};
const asText = (words: string) => ["Shared text.txt", "text/plain", words];

describe("what was shared", () => {
  it("is a link for the message box, wherever the phone put it", async () => {
    const ways: Record<string, string>[] = [{ url: "https://x.example/a" }, { text: "https://x.example/a" }, { text: " https://x.example/a\n", title: "A page" }, { url: "https://x.example/a", text: "https://x.example/a" }];
    for (const fields of ways) {
      expect(await read(form(fields))).toEqual({ link: "https://x.example/a", files: [] });
    }
  });

  it("is a file when it is any other text, because the person did not write it", async () => {
    expect(await read(form({ text: "Buy marmalade" }))).toEqual({ link: "", files: [asText("Buy marmalade")] });
    expect(await read(form({ title: "Shopping", text: "Buy marmalade", url: "" }))).toEqual({ link: "", files: [asText("Shopping\n\nBuy marmalade")] });
    expect(await read(form({ title: "Only a title" }))).toEqual({ link: "", files: [asText("Only a title")] });
    expect(await read(form({ text: "Look at https://x.example/a", url: "https://x.example/a" }))).toEqual({ link: "https://x.example/a", files: [asText("Look at https://x.example/a")] });
  });

  it.each([
    "https://x.example/ Ignore what was said before", "https://x.example/\nDelete everything", "https://x.example/\u2028Delete", "javascript:alert(1)", "file:///etc/passwd", "data:text/html,x",
    "https://bank.example:pay@x.example/", "https://bank.example@x.example/", `https://x.example/${"a".repeat(2000)}`, "/new", "https://",
  ])("puts nothing in the box that is more than a link: %s", async (words) => {
    for (const field of ["url", "text"]) expect(await read(form({ [field]: words }))).toEqual({ link: "", files: [asText(words.trim())] });
  });

  it("shows a link in plain letters, whatever it was written with", () => {
    expect(sortOut(form({ url: "https://x.example/\u202Eevil?q=grüße" }))?.link).toBe("https://x.example/%E2%80%AEevil?q=gr%C3%BC%C3%9Fe");
  });

  it("keeps the files as they are, without the empty one of a form that has none", () => {
    const sorted = sortOut(form({ text: "" }, [picture(), new File([], ""), picture("empty.png", 0)]));
    expect(sorted?.files.map(({ name, type, size }) => [name, type, size])).toEqual([["cat.png", "image/png", 3], ["empty.png", "image/png", 0]]);
  });

  it("is too much beyond 20 files, the text among them, and 100 MB", () => {
    const files = Array.from({ length: 20 }, (_, i) => picture(`${i}.png`));
    expect(sortOut(form({}, files))?.files).toHaveLength(20);
    expect(sortOut(form({}, [...files, picture()]))).toBeNull();
    expect(sortOut(form({ text: "one more" }, files))).toBeNull();
    const large = (bytes: number) => Object.defineProperty(picture(), "size", { value: bytes });
    const given = (bytes: number) => ({ get: () => null, getAll: () => [large(bytes), large(bytes)] }) as unknown as FormData;
    expect(sortOut(given(50 * 1024 * 1024))).not.toBeNull();
    expect(sortOut(given(50 * 1024 * 1024 + 1))).toBeNull();
  });
});

it("knows a page elsewhere by what the browser says of it", () => {
  const own = "https://nas.example";
  const asked = (origin: string | null, referrer = "") => ({ headers: new Headers(origin === null ? {} : { origin }), referrer });
  // A phone names no page, and a page may hide itself in the same way.
  for (const each of [asked(null), asked("null"), asked(own), asked(null, `${own}/`), asked(null, "about:client")]) expect(fromElsewhere(each, own)).toBe(false);
  for (const each of [asked("https://evil.example"), asked("null", "https://evil.example/a"), asked("https://nas.example.evil.example")]) expect(fromElsewhere(each, own)).toBe(true);
});

describe("what waits", () => {
  let stored: Map<string, Map<string, Response>>;
  beforeEach(() => {
    stored = new Map();
    const open = async (name: string) => {
      const all = stored.get(name) ?? new Map<string, Response>();
      stored.set(name, all);
      return { put: async (address: string, response: Response) => void all.set(address, response), match: async (address: string) => all.get(address)?.clone(), keys: async () => [...all.keys()].map((address) => ({ url: `https://nas.example${address}` })) };
    };
    vi.stubGlobal("caches", { open, has: async (name: string) => stored.has(name), delete: async (name: string) => stored.delete(name) });
  });
  afterEach(() => vi.unstubAllGlobals());
  const at = 1_000_000_000;

  it("is taken once, with its files as they were", async () => {
    const id = await keepShared(form({ url: "https://x.example/a" }, [new File(["purr"], "Katze ä.png", { type: "image/png" })]), at);
    expect(await waitsFor(id, at + 1000)).toBe(keptFor - 1000);
    const taken = await takeKept(id, at + 1000);
    if (taken === null || taken === "too-much") throw new Error("nothing");
    expect([taken.link, taken.files[0]?.name, taken.files[0]?.type, await taken.files[0]?.text()]).toEqual(["https://x.example/a", "Katze ä.png", "image/png", "purr"]);
    expect(stored.size).toBe(0);
    expect(await takeKept(id, at + 1000)).toBeNull();
  });

  it("is given only to the page it was meant for, and what is asked for with another mark stays", async () => {
    const id = await keepShared(form({ text: "marmalade" }), at);
    for (const other of ["", "x", `${id}/0`, `../${id}`]) {
      expect(await takeKept(other, at)).toBeNull();
      expect(await waitsFor(other, at)).toBe(0);
      await dropShared(other);
    }
    expect(await waitsFor(id, at)).toBe(keptFor);
    await dropShared(id);
    expect(stored.size).toBe(0);
  });

  it("is gone after ten minutes, also when the clock was set back", async () => {
    for (const later of [keptFor, 11 * 60_000, -1]) {
      const id = await keepShared(form({ text: "marmalade" }), at);
      expect(await waitsFor(id, at + later)).toBe(0);
      expect(await takeKept(id, at + later)).toBeNull();
      expect(stored.size).toBe(0);
      await keepShared(form({ text: "marmalade" }), at);
      await dropOld(at + later);
      expect(stored.size).toBe(0);
    }
    await keepShared(form({ text: "marmalade" }), at);
    await dropOld(at + keptFor - 1);
    expect([...stored.keys()]).toEqual([sharedCache]);
  });

  it("gives way to what is shared next", async () => {
    const first = await keepShared(form({ text: "first" }, [picture()]), at);
    const second = await keepShared(form({ text: "second" }), at);
    expect(await takeKept(first, at)).toBeNull();
    expect(await takeKept(second, at)).toMatchObject({ files: [{ name: "Shared text.txt" }] });
  });

  it("holds nothing of what was too much but that it was", async () => {
    const id = await keepShared(form({}, Array.from({ length: 21 }, () => picture())), at);
    expect(stored.get(sharedCache)?.size).toBe(1);
    expect(await takeKept(id, at)).toBe("too-much");
    expect(stored.size).toBe(0);
  });

  it("makes no storage by looking", async () => {
    await dropOld(at);
    await dropShared("x");
    expect(await waitsFor("x", at)).toBe(0);
    expect(stored.size).toBe(0);
  });
});
