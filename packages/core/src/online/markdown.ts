import { PageLinks, picture } from "./page-links.ts";

const words = String.raw`\[((?:[^\[\]\\]|\\.|\[(?:[^\[\]\\]|\\.)*\])*)\]`;
const target = String.raw`(?:<([^<>\n]*)>|((?:[^\s()\\]|\\.|\([^\s()]*\))*))`;
const hint = String.raw`(?:\s+(?:"[^"]*"|'[^']*'|\([^()]*\)))?`;
const image = new RegExp(String.raw`!${words}(?:\(\s*${target}${hint}\s*\)|\[[^\[\]]*\])`, "g");
const link = new RegExp(String.raw`${words}(?:\(\s*${target}${hint}\s*\)|\[([^\[\]]*)\])?`, "g");
const definition = new RegExp(String.raw`^ {0,3}\[([^\[\]\n]+)\]:[ \t]*${target}${hint.replaceAll(String.raw`\s`, String.raw`[ \t]`)}[ \t]*$\n?`, "gm");
const key = (name: string) => name.replace(/\s+/g, " ").trim().toLowerCase();

/** Parts of the text by turns: outside blocks of code, and such a block. */
function parts(text: string): { code: boolean; text: string }[] {
  const all: { code: boolean; lines: string[] }[] = [{ code: false, lines: [] }];
  let fence = "";
  for (const line of text.split("\n")) {
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!fence && mark) { fence = mark[1] ?? ""; all.push({ code: true, lines: [line] }); continue; }
    all.at(-1)?.lines.push(line);
    if (fence && mark?.[1]?.startsWith(fence) && !mark[2]?.trim()) { fence = ""; all.push({ code: false, lines: [] }); }
  }
  return all.map((part) => ({ code: part.code, text: part.lines.join("\n") }));
}

/** Markdown from a site, with numbers in the place of addresses. What stands in blocks of code stays as it is. */
export function readMarkdown(text: string, address: string, number: number): { title: string; text: string; links: string[] } {
  const links = new PageLinks(address, number), defined = new Map<string, string>();
  const outside = (change: (text: string) => string) => (part: { code: boolean; text: string }) => (part.code ? part : { code: false, text: change(part.text) });
  const plain = parts(text).map(outside((part) => part
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(definition, (_whole, name: string, inBrackets?: string, bare?: string) => { if (!defined.has(key(name))) defined.set(key(name), inBrackets ?? bare ?? ""); return ""; })));
  const written = plain.map(outside((part) => part
    .replace(/<img\b([^<>]{0,4000})>/gi, (_whole, attributes: string) => picture(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attributes)?.slice(1).find(Boolean) ?? ""))
    .replace(image, (_whole, description: string) => picture(description))
    // Links are numbered in the order of the text, whichever of the forms they have.
    .replace(new RegExp(String.raw`<a\b([^<>]{0,4000})>((?:[^<]|<(?!/?a\b)){0,2000})</a\s*>|<(https?://[^\s<>]+)>|${link.source}`, "gi"), (whole: string, attributes?: string, inTag?: string, bare?: string, shown?: string, inBrackets?: string, plainTarget?: string, reference?: string) => {
      if (attributes !== undefined) return links.write(inTag ?? "", /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attributes)?.slice(1).find(Boolean) ?? "#");
      if (bare !== undefined) return links.write(bare, bare);
      if (shown === undefined) return whole;
      const place = inBrackets ?? plainTarget;
      // A link inside the words of another one would keep its address.
      const words = shown.replace(link, (inner: string, innerWords: string, inTags?: string, innerTarget?: string) => ((inTags ?? innerTarget) === undefined ? inner : innerWords));
      if (place !== undefined) return links.write(words, place);
      const known = defined.get(key(reference || shown));
      return known === undefined ? whole : links.write(words, known);
    })));
  const title = written.filter((part) => !part.code).map((part) => /^ {0,3}# +(.+)$/m.exec(part.text)?.[1]).find(Boolean) ?? "";
  return { title: title.replace(/\]\(\/web\/\d+\/\d+\)/g, "]").replace(/[[\]]|\s#+\s*$/g, "").trim(), text: written.map((part) => part.text).join("\n"), links: links.addresses };
}
