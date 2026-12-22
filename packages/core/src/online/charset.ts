function decoderFor(label: string | null | undefined): TextDecoder | undefined {
  if (!label) return undefined;
  try { return new TextDecoder(label.trim()); } catch { return undefined; }
}

function byteOrderMark(bytes: Uint8Array): string | undefined {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  return bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : undefined;
}

/** What the beginning of an HTML page says about itself. A page whose beginning can be read this way is not UTF-16, whatever it says. */
function declared(bytes: Uint8Array): string | undefined {
  const label = /<meta\b[^>]*?\bcharset\s*=\s*["']?\s*([\w:.-]+)/i.exec(Buffer.from(bytes.subarray(0, 1024)).toString("latin1"))?.[1];
  return label && /^utf-?16/i.test(label) ? "utf-8" : label;
}

/** The text of a page: by the header, else a byte order mark, else what the page says, else UTF-8 when it is valid, else windows-1252. */
export function decode(bytes: Uint8Array, header: string | null, isHtml: boolean): string {
  const decoder = decoderFor(header) ?? decoderFor(byteOrderMark(bytes)) ?? (isHtml ? decoderFor(declared(bytes)) : undefined);
  if (decoder) return decoder.decode(bytes);
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch { return new TextDecoder("windows-1252").decode(bytes); }
}
