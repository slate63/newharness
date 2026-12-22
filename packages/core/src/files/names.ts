import { basename, extname } from "node:path";

/** A file's name from outside, made harmless: without folders before it, and never hidden. The cut can go through a character of two units, whose half no table takes. */
export const cleanName = (given: string): string => basename(given.replace(/\\/g, "/")).replace(/[^\p{L}\p{N} ._()-]/gu, "_").replace(/^\.+/, "").slice(0, 120).toWellFormed() || "file";

/** `report.docx`, then `report (2).docx` and so on, where the name is taken. */
export function numbered(name: string, copy: number): string {
  const extension = extname(name);
  return copy < 2 ? name : `${name.slice(0, name.length - extension.length)} (${copy})${extension}`;
}

/** Shortened to what a disk takes, which counts bytes, with room for a number. The ending stays. */
export function fittingName(name: string, most = 240): string {
  if (Buffer.byteLength(name) <= most) return name;
  const extension = Buffer.byteLength(extname(name)) <= 40 ? extname(name) : "";
  const stem = [...name.slice(0, name.length - extension.length)];
  while (Buffer.byteLength(stem.join("") + extension) > most) stem.pop();
  return stem.join("") + extension;
}
