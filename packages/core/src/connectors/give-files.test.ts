import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { UserError } from "../errors.ts";
import { FileTooLarge } from "../workspace/workspace.ts";
import { findMarkers, giveFiles, lookAt, readAgain, standIns, takesFile } from "./give-files.ts";

const object = (properties: Record<string, unknown>, extra: object = {}) => ({ type: "object", properties, ...extra });
const text = { type: "string" };
const contents: Record<string, Buffer> = { "/attachments/hello.txt": Buffer.from("hello"), "/workspace/report.pdf": Buffer.from("%PDF-1.7 words") };
const read = async (path: string) => { const bytes = contents[path]; if (!bytes) throw new UserError("not-found", `${path} does not exist.`); return bytes; };
const marker = { file: "/attachments/hello.txt" };
const given = async (schema: object, args: Record<string, unknown>) => (await giveFiles(schema, args, read, "base64")).args;

const made: string[] = [];
afterEach(() => { for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true }); });
const folder = () => { const path = mkdtempSync(join(tmpdir(), "nh-give-")); made.push(path); return path; };

describe("a file in the arguments of a tool", () => {
  it("becomes base64, and a data address where the field wants one", async () => {
    const wants = async (field: object) => (await given(object({ content: field }), { content: marker })).content;
    expect(await wants(text)).toBe("aGVsbG8=");
    const address = "data:text/plain;base64,aGVsbG8=";
    expect(await wants({ ...text, description: "A data URL" })).toBe(address);
    expect(await wants({ ...text, description: "Such as data:image/png;base64,..." })).toBe(address);
    expect(await wants({ ...text, format: "uri" })).toBe(address);
    expect(await wants({ ...text, format: "data-url" })).toBe(address);
    expect(await wants({ ...text, description: "Metadata: as base64" })).toBe("aGVsbG8=");
    expect(await wants({ type: "object", "x-nh-file": true })).toEqual({ name: "hello.txt", mediaType: "text/plain", data: "aGVsbG8=" });
  });

  it("is found at any depth, also behind references and choices", async () => {
    const schema = object({ mails: { type: "array", items: { $ref: "#/$defs/mail" } } }, { $defs: { mail: object({ parts: { anyOf: [{ type: "null" }, { type: "array", items: { ...text, format: "uri" } }] } }) } });
    const args = { mails: [{ parts: [marker, "as it is"] }] };
    expect(findMarkers(schema, args)).toEqual(["/attachments/hello.txt"]);
    expect(await given(schema, args)).toEqual({ mails: [{ parts: ["data:text/plain;base64,aGVsbG8=", "as it is"] }] });
    // What was called for stays as it was: the conversation keeps it.
    expect(args.mails[0]?.parts[0]).toEqual(marker);
  });

  it("is left alone where the tool has a field called file of its own", async () => {
    const own = object({ file: text });
    for (const field of [own, { $ref: "#/$defs/own" }, { anyOf: [text, own] }, { allOf: [{ $ref: "#/$defs/own" }] }]) {
      const schema = object({ source: field }, { $defs: { own } });
      expect(findMarkers(schema, { source: marker })).toEqual([]);
      expect(await given(schema, { source: marker })).toEqual({ source: marker });
    }
    expect(findMarkers(own, marker)).toEqual([]);
    // The arguments as a whole are never a file.
    expect(findMarkers(object({}), marker)).toEqual([]);
    expect(findMarkers(own, { file: marker })).toEqual([marker.file]);
  });

  it("is only an object with nothing else in it", () => {
    const schema = object({ a: {} });
    for (const a of [{ file: "x", mode: "r" }, { file: 1 }, { file: null }, ["file"], "file"]) expect(findMarkers(schema, { a })).toEqual([]);
  });

  it("does not run in circles in a definition that refers to itself", () => {
    const loop = { $ref: "#/$defs/a", $defs: { a: { $ref: "#/$defs/b" }, b: { anyOf: [{ $ref: "#/$defs/a" }, { $ref: "#/nowhere/%zz" }] } } };
    expect(findMarkers(loop, { deep: { deeper: marker } })).toEqual([marker.file]);
    expect(takesFile(loop)).toBe(false);
  });

  it("has a stand-in of the same form before anything is read", () => {
    const schema = object({ plain: text, address: { ...text, format: "uri" }, whole: { "x-nh-file": true } });
    const args = { plain: marker, address: marker, whole: marker };
    expect(standIns(schema, args, "base64")).toEqual({ plain: "AA==", address: "data:text/plain;base64,AA==", whole: { name: "hello.txt", mediaType: "text/plain", data: "AA==" } });
    expect(standIns(schema, { plain: marker }, { folder: "/nowhere", inside: "/home/user" })).toEqual({ plain: "/home/user/received/hello.txt" });
  });
});

describe("a file for a program", () => {
  it("is copied to its home folder, each to a place of its own", async () => {
    const home = folder();
    const place = { folder: home, inside: "/home/user" };
    const [first, second] = [await giveFiles(object({ path: text }), { path: marker }, read, place), await giveFiles(object({ path: text }), { path: marker }, read, place)];
    expect(first.args.path).toMatch(/^\/home\/user\/received\/[0-9a-z]{6}\/hello\.txt$/);
    expect(second.args.path).not.toBe(first.args.path);
    expect(readFileSync(join(home, String(first.args.path).slice("/home/user/".length)), "utf8")).toBe("hello");
  });

  it("is given as its content where the field says so, and then no copy is made", async () => {
    const home = folder();
    const place = { folder: home, inside: "/home/user" };
    const wants = async (field: object) => (await giveFiles(object({ content: field }), { content: marker }, read, place)).args.content;
    expect(await wants({ ...text, description: "The picture as base64" })).toBe("aGVsbG8=");
    expect(await wants({ ...text, contentEncoding: "base64" })).toBe("aGVsbG8=");
    expect(await wants({ ...text, description: "A data URL" })).toBe("data:text/plain;base64,aGVsbG8=");
    expect(await wants({ ...text, format: "data-url" })).toBe("data:text/plain;base64,aGVsbG8=");
    expect(await wants({ type: "object", "x-nh-file": true })).toMatchObject({ data: "aGVsbG8=" });
    expect(readdirSync(home)).toEqual([]);
    expect(standIns(object({ content: { ...text, description: "The picture as base64" } }), { content: marker }, place)).toEqual({ content: "AA==" });
    expect(await wants({ ...text, description: "The path of a picture, not base64" })).toMatch(/^\/home\/user\/received\//);
  });

  it("is never written through a link that the program made", async () => {
    const [home, elsewhere] = [folder(), folder()];
    symlinkSync(elsewhere, join(home, "received"));
    await expect(giveFiles(object({ path: text }), { path: marker }, read, { folder: home, inside: "/home/user" })).rejects.toThrow();
    expect(readdirSync(elsewhere)).toEqual([]);
  });
});

describe("what a person is told of a file", () => {
  /** As a workspace does it: paths are made whole, and the size is known before anything is read. */
  const workspace = (sizes: Record<string, number> = {}) => {
    const opened: string[] = [];
    return {
      opened,
      resolve: (path: string) => ({ path: path.startsWith("/") ? path : `/workspace/${path}`, writable: false }),
      readBytes: async (path: string, limit: number) => {
        const size = sizes[path] ?? (await read(path)).length;
        if (size > limit) throw new FileTooLarge(path, size);
        opened.push(path);
        return sizes[path] === undefined ? read(path) : Buffer.alloc(size);
      },
    };
  };

  it("comes from the file: its size, and its kind by the first bytes", async () => {
    const files = await lookAt(workspace(), ["report.pdf", "/workspace/report.pdf", "/attachments/hello.txt"]);
    expect([...files.values()].map(({ path, name, bytes, mediaType }) => [path, name, bytes, mediaType])).toEqual([
      ["/workspace/report.pdf", "report.pdf", 14, "application/pdf"], ["/workspace/report.pdf", "report.pdf", 14, "application/pdf"], ["/attachments/hello.txt", "hello.txt", 5, "text/plain"],
    ]);
    contents["/workspace/key.pdf"] = Buffer.from("-----BEGIN KEY-----");
    contents["/workspace/odd.png"] = Buffer.from([0, 159, 146, 150]);
    expect([...(await lookAt(workspace(), ["key.pdf", "odd.png"])).values()].map((file) => file.mediaType)).toEqual(["text/plain", "application/octet-stream"]);
  });

  it("is refused before reading when it is too large, or too many", async () => {
    const large = workspace({ "/workspace/large.bin": 26_000_000 });
    await expect(lookAt(large, ["large.bin"])).rejects.toThrow("/workspace/large.bin is 26 MB. An MCP server can be given files up to 25 MB.");
    expect(large.opened).toEqual([]);
    const several = workspace({ "/workspace/a": 20_000_000, "/workspace/b": 20_000_000, "/workspace/c": 20_000_000 });
    await expect(lookAt(several, ["a", "b", "c"])).rejects.toThrow("The files are larger than 50 MB together. An MCP server can be given no more in one call.");
    expect(several.opened).toEqual(["/workspace/a", "/workspace/b"]);
    // The same one three times is sent three times.
    await expect(lookAt(several, ["a", "a", "a"])).rejects.toThrow("larger than 50 MB together");
    await expect(lookAt(workspace(), Array.from({ length: 11 }, () => "/attachments/hello.txt"))).rejects.toThrow("An MCP server can be given up to 10 files in one call.");
  });

  it("no longer counts once the file was changed", async () => {
    const place = workspace();
    contents["/workspace/draft.txt"] = Buffer.from("one");
    const files = await lookAt(place, ["draft.txt"]);
    const again = readAgain(place, files);
    expect((await again("draft.txt")).toString()).toBe("one");
    for (const change of ["two", "much longer"]) {
      contents["/workspace/draft.txt"] = Buffer.from(change);
      await expect(again("draft.txt")).rejects.toThrow("The file was changed while the user was asked. Call the tool again.");
    }
    delete contents["/workspace/draft.txt"];
    await expect(again("draft.txt")).rejects.toThrow("does not exist");
    // Only what stood on the card can be read.
    await expect(again("/attachments/hello.txt")).rejects.toThrow("The file was changed");
  });
});

describe("whether a tool takes a file", () => {
  it("is told by the name or the words of a field", () => {
    for (const properties of [{ content: { ...text, description: "The image, Base64 encoded" } }, { contentBase64: text }, { file_content: text }, { a: object({ b: { type: "array", items: { ...text, description: "File content" } } }) }, { a: { "x-nh-file": true } }]) expect(takesFile(object(properties)), JSON.stringify(properties)).toBe(true);
    for (const properties of [{ title: text }, { isBase64: { type: "boolean" } }, { file: { ...text, description: "Path of a file" } }]) expect(takesFile(object(properties)), JSON.stringify(properties)).toBe(false);
  });
});

it("writes nothing for a program when a file cannot be read", async () => {
  const home = folder();
  mkdirSync(join(home, "own"));
  writeFileSync(join(home, "own", "x"), "x");
  await expect(giveFiles(object({ path: text }), { path: { file: "/gone" } }, read, { folder: home, inside: "/home/user" })).rejects.toThrow("/gone does not exist.");
  expect(readdirSync(home)).toEqual(["own"]);
});
