import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { avif, bmp, box, gif, jpeg, png, svg, webp } from "../../../../tests/fixtures/pictures.ts";
import { headBytes, pictureOf } from "./header.ts";

const still = (mediaType: string, width: number, height: number) => ({ mediaType, width, height, moving: false });
const u16 = (value: number) => { const bytes = Buffer.alloc(2); bytes.writeUInt16BE(value); return bytes; };

describe("the kind and size of a picture", () => {
  it("are read from the first bytes of all seven types", () => {
    expect(pictureOf(png(1000, 600))).toEqual(still("image/png", 1000, 600));
    expect(pictureOf(jpeg(400, 300))).toEqual(still("image/jpeg", 400, 300));
    expect(pictureOf(gif(320, 200))).toEqual(still("image/gif", 320, 200));
    for (const kind of ["lossy", "lossless", "extended"] as const) expect(pictureOf(webp(640, 480, kind)), kind).toEqual(still("image/webp", 640, 480));
    expect(pictureOf(avif(1920, 1080))).toEqual(still("image/avif", 1920, 1080));
    expect(pictureOf(bmp(64, 48))).toEqual(still("image/bmp", 64, 48));
    expect(pictureOf(svg('width="120" height="80"'))).toEqual(still("image/svg+xml", 120, 80));
  });

  it("are as shown where a photo says that it lies on its side", () => {
    for (const little of [true, false]) {
      for (const orientation of [1, 2, 3, 4]) expect(pictureOf(jpeg(400, 300, { orientation, little }))).toEqual(still("image/jpeg", 400, 300));
      for (const orientation of [5, 6, 7, 8]) expect(pictureOf(jpeg(400, 300, { orientation, little }))).toEqual(still("image/jpeg", 300, 400));
    }
    expect(pictureOf(avif(400, 300, { turns: 1 }))).toEqual(still("image/avif", 300, 400));
    expect(pictureOf(avif(400, 300, { turns: 2 }))).toEqual(still("image/avif", 400, 300));
  });

  it("say whether it moves", () => {
    for (const moving of [png(10, 20, { frames: 3 }), gif(10, 20, { frames: 2 }), webp(10, 20, "moving"), avif(10, 20, { moving: true })]) expect(pictureOf(moving)).toMatchObject({ width: 10, height: 20, moving: true });
    for (const single of [png(10, 20, { frames: 1 }), gif(10, 20, { loops: true })]) expect(pictureOf(single)).toMatchObject({ moving: false });
    // The second frame of a large one lies behind what is read. That it repeats says enough.
    const large = gif(10, 20, { frames: 2, loops: true, frameBytes: headBytes });
    expect(pictureOf(large.subarray(0, headBytes))).toMatchObject({ moving: true });
  });

  it("are those of the picture itself, and not of a small one that comes with it", () => {
    expect(pictureOf(avif(1920, 1080, { thumbnail: [160, 90] }))).toMatchObject({ width: 1920, height: 1080 });
    const preview = Buffer.concat([Buffer.from([0xff, 0xed]), u16(2 + jpeg(16, 12).length), jpeg(16, 12)]);
    const photo = jpeg(400, 300);
    expect(pictureOf(Buffer.concat([photo.subarray(0, 2), preview, photo.subarray(2)]))).toMatchObject({ width: 400, height: 300 });
  });

  it("are found in a drawing whichever way it gives its size", () => {
    const size = (attributes: string) => { const found = pictureOf(svg(attributes)); return found && [found.width, found.height]; };
    expect(size('viewBox="0 0 24 12"')).toEqual([24, 12]);
    expect(size("viewBox='0,0,24,12' width='48px'")).toEqual([48, 24]);
    expect(size('viewBox="0 0 24 12" height="48"')).toEqual([96, 48]);
    expect(size('width="1in" height="72pt"')).toEqual([96, 96]);
    expect(size('width="100%" height="100%" viewBox="0 0 30 40"')).toEqual([30, 40]);
    expect(size("")).toEqual([300, 150]);
    for (const odd of ['width="0" height="0"', 'width="1e999" height="NaN"', 'viewBox="0 0 -1 x"', 'width="-5" height="5"']) expect(size(odd), odd).toEqual(expect.arrayContaining([expect.any(Number)]));
    const [width = 0, height = 0] = size('width="999999999" height="0.001"') ?? [];
    expect([Number.isSafeInteger(width), height]).toEqual([true, 1]);
  });

  it("are found behind what may stand before a drawing", () => {
    const before = '\uFEFF<?xml version="1.0"?>\n<!-- <html> -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://x/svg.dtd" [ <!ENTITY a "]>"> ]>\n';
    expect(pictureOf(Buffer.concat([Buffer.from(before), svg('width="5" height="6"')]))).toEqual(still("image/svg+xml", 5, 6));
  });

  it("are not found in anything else, whatever it holds", () => {
    const page = "<!doctype html><html><body><svg width='1' height='1'></svg></body></html>";
    const others = [
      "", "hello", page, `<!-- x -->${page}`, "<!DOCTYPE html><svg width='1' height='1'/>", "<html><svg/></html>", "<svgs width='1'/>", "<SVG/>", "<svg", "<svg width='1", "<svg width=1>", "<!-- never closed <svg>", "<!DOCTYPE svg [ <svg>",
      "BMW is a company in Munich, and this is a text about it.", "%PDF-1.7", "GIF89a", "\x89PNG", "RIFF1234WAVEfmt ",
    ];
    for (const other of others) expect(pictureOf(Buffer.from(other)), other).toBeUndefined();
    // Photos of a phone in another format that is built the same way.
    expect(pictureOf(avif(40, 30, { brand: "heic" }))).toBeUndefined();
  });

  it("are not made up where the header is damaged", () => {
    for (const none of [png(0, 5), png(5, 0), jpeg(5, 0), gif(0, 1), bmp(0, 1), avif(0, 5)]) expect(pictureOf(none)).toBeUndefined();
    for (const whole of [png(5, 5), jpeg(5, 5), gif(5, 5), webp(5, 5, "lossy"), webp(5, 5, "extended"), bmp(5, 5), avif(5, 5)]) {
      expect(pictureOf(whole.subarray(0, 8))).toBeUndefined();
      for (let length = 0; length < whole.length; length++) expect(() => pictureOf(whole.subarray(0, length))).not.toThrow();
    }
    expect(pictureOf(Buffer.concat([jpeg(5, 5).subarray(0, 2), Buffer.from([0xff, 0xe0, 0, 0]), jpeg(5, 5).subarray(2)]))).toBeUndefined();
  });

  it("never take long or fail, whatever the bytes say", () => {
    const samples = [png(5, 5), jpeg(5, 5, { orientation: 6 }), gif(5, 5), webp(5, 5, "lossy"), webp(5, 5, "lossless"), webp(5, 5, "extended"), bmp(5, 5), avif(5, 5), svg('width="5" height="5"'), Buffer.alloc(0)];
    for (let round = 0; round < 10_000; round++) {
      const sample = samples[round % samples.length] as Buffer;
      const bytes = Buffer.concat([sample.subarray(0, round % 7 ? Math.floor(Math.random() * sample.length) : 12), randomBytes(200)]);
      const found = pictureOf(bytes);
      if (found) expect([found.width, found.height].every((side) => Number.isSafeInteger(side) && side > 0)).toBe(true);
    }
    const repeated = (text: string) => Buffer.from(text.repeat(Math.ceil(headBytes / text.length)));
    const hostile = [
      Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(headBytes, 0xff)]), Buffer.concat([gif(5, 5).subarray(0, 13), repeated("!\xf9\x01")]), repeated("<!---->"), repeated("<?"), repeated("<!DOCTYPE svg ["),
      Buffer.concat([Buffer.from("<svg "), repeated("a='1' ")]), Buffer.concat([Buffer.from("<svg "), repeated(" ")]), Buffer.concat([Buffer.from("<svg width='"), repeated("1"), Buffer.from("'>")]),
      Buffer.concat([avif(5, 5).subarray(0, 24), box("meta", Buffer.alloc(4), box("iprp", box("ipco", repeated("\0\0\0\x08ispe")), box("ipma", Buffer.from([0, 0, 0, 0, 255, 255, 255, 255]), Buffer.alloc(headBytes))))]),
    ];
    for (const bytes of hostile) {
      const begun = performance.now();
      expect(() => pictureOf(bytes)).not.toThrow();
      expect(performance.now() - begun).toBeLessThan(1000);
    }
  });
});
