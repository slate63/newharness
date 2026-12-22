import { describe, expect, it } from "vitest";
import { belongsInSkill, crc32, packZip } from "./zip.ts";

const text = (value: string): Uint8Array => new TextEncoder().encode(value);

/** Reads a stored zip the way an unpacker does: from the end record to the directory to each file. */
function unpack(zip: Uint8Array): Record<string, string> {
  const view = new DataView(zip.buffer);
  const end = zip.length - 22;
  expect(view.getUint32(end, true)).toBe(0x06054b50);
  const found: Record<string, string> = {};
  let at = view.getUint32(end + 16, true);
  for (let left = view.getUint16(end + 10, true); left > 0; left--) {
    expect(view.getUint32(at, true)).toBe(0x02014b50);
    const [size, nameLength, start] = [view.getUint32(at + 24, true), view.getUint16(at + 28, true), view.getUint32(at + 42, true)];
    const name = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLength));
    expect(view.getUint32(start, true)).toBe(0x04034b50);
    const from = start + 30 + view.getUint16(start + 26, true) + view.getUint16(start + 28, true);
    const bytes = zip.subarray(from, from + size);
    expect(view.getUint32(at + 16, true)).toBe(crc32(bytes));
    found[name] = new TextDecoder().decode(bytes);
    at += 46 + nameLength;
  }
  expect(at).toBe(end);
  return found;
}

describe("the zip writer", () => {
  it("computes the standard checksum", () => {
    expect(crc32(text("123456789"))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });
  it("keeps names, folders, empty files and other alphabets", () => {
    const files = { "tea/SKILL.md": "---\nname: tea\n---\n", "tea/scripts/brew.py": "print('té')", "tea/empty": "", "tea/茶.txt": "お茶" };
    expect(unpack(packZip(Object.entries(files).map(([path, value]) => ({ path, bytes: text(value) }))))).toEqual(files);
    expect(unpack(packZip([]))).toEqual({});
  });
  it("leaves out files that are not part of a skill", () => {
    expect(["a/SKILL.md", "a/.git/config", "a/.DS_Store", "a/.gitignore", "__MACOSX/x"].filter(belongsInSkill)).toEqual(["a/SKILL.md", "a/.gitignore"]);
  });
});
