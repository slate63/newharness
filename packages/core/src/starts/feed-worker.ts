import { XMLParser } from "fast-xml-parser";
import { firstOf, readable } from "../online/characters.ts";
import { decode } from "../online/charset.ts";
import { readMail } from "../online/html.ts";
import { sha256 } from "../storage/ids.ts";
import type { FeedEntry, FeedInput, ReadFeed } from "./feed.ts";

const mostEntries = 20, longestTitle = 300, longestText = 10_000, longestAddress = 2000;
const notAFeed = "This is not a feed that can be read. It has to be RSS, Atom or JSON Feed.";

type Node = Record<string, unknown>;
type Found = { id: string; at: string; read: () => { title: string; author: string; address: string; text: string } };

const isNode = (value: unknown): value is Node => typeof value === "object" && value !== null && !Array.isArray(value);
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : value === undefined ? [] : [value]);
const nodes = (value: unknown): Node[] => listOf(value).filter(isNode);

const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** The five names that XML itself knows, and numbers. A document cannot bring names of its own. */
const decoded = (text: string): string => text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (whole, number?: string, hex?: string, name?: string) => {
  if (name) return named[name.toLowerCase()] ?? whole;
  const code = number ? Number(number) : Number.parseInt(hex ?? "", 16);
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});
/** What an element holds. In a CDATA section every sign stands for itself. */
function textOf(value: unknown): string {
  const [first] = listOf(value);
  if (typeof first === "string") return first.split(/<!\[CDATA\[([\s\S]*?)\]\]>/).map((part, index) => (index % 2 ? part : decoded(part))).join("");
  return isNode(first) ? textOf(first["#text"]) + listOf(first["#cdata"]).join("") : "";
}
const firstText = (...values: unknown[]): string => values.map((value) => textOf(value).trim()).find(Boolean) ?? "";
const plainText = (value: unknown): string => (typeof value === "string" || typeof value === "number" ? String(value) : "");
/** Hidden parts are left out, and a link shows where it leads. */
function fromHtml(html: string): string {
  if (!html.trim()) return "";
  const read = readMail(html, false);
  return read.ok ? read.text : "";
}

function ofRss(item: Node): Found {
  const link = firstText(item.link), guid = firstText(item.guid), title = firstText(item.title), at = firstText(item.pubDate, item["dc:date"]);
  return {
    id: guid || plainText(item["@rdf:about"]) || link || `${title}\n${at}`, at,
    read: () => ({ title, author: firstText(item["dc:creator"], item.author), address: link || (/^https?:/i.test(guid) ? guid : ""), text: fromHtml(firstText(item["content:encoded"], item.description)) }),
  };
}
/** A text of Atom says itself what it is. */
function atomText(value: unknown, isTitle = false): string {
  const [first] = listOf(value), type = isNode(first) ? plainText(first["@type"]).toLowerCase() : "";
  const text = type === "xhtml" && isNode(first) ? plainText(first["#text"]) : textOf(first);
  return /html/.test(type) ? fromHtml(text) : isTitle || !type.includes("/") || type.startsWith("text/") ? text : "";
}
function ofAtom(entry: Node): Found {
  const links = nodes(entry.link), link = plainText((links.find((each) => [undefined, "alternate"].includes(each["@rel"] as string | undefined)) ?? links[0])?.["@href"]);
  const at = firstText(entry.published, entry.updated);
  return {
    id: firstText(entry.id) || link || `${firstText(entry.title)}\n${at}`, at,
    read: () => ({ title: atomText(entry.title, true), author: firstText(nodes(entry.author)[0]?.name), address: decoded(link), text: atomText(entry.content) || atomText(entry.summary) }),
  };
}
function ofJson(item: Node): Found {
  const url = plainText(item.url) || plainText(item.external_url), title = plainText(item.title), at = plainText(item.date_published);
  const text = plainText(item.content_text);
  return {
    id: plainText(item.id) || url || `${title}\n${at}`, at,
    read: () => ({ title, author: plainText((nodes(item.authors)[0] ?? nodes(item.author)[0])?.name), address: url, text: text || fromHtml(plainText(item.content_html)) || plainText(item.summary) }),
  };
}

/** All entries in the order of the document, or nothing when it is no feed. */
function entriesOf(text: string): Found[] | undefined {
  if (text.startsWith("{")) {
    const feed = JSON.parse(text) as unknown;
    return isNode(feed) && /^https?:\/\/(?:www\.)?jsonfeed\.org\/version\//.test(plainText(feed.version)) && Array.isArray(feed.items) ? nodes(feed.items).map(ofJson) : undefined;
  }
  const root = new XMLParser({
    ignoreAttributes: false, attributeNamePrefix: "@", cdataPropName: "#cdata", processEntities: false, parseTagValue: false, parseAttributeValue: false, stopNodes: ["*.content", "*.summary"],
  }).parse(text) as Node;
  const rss = nodes(root.rss)[0], rdf = nodes(root["rdf:RDF"])[0];
  if (rss) return nodes(rss.channel).flatMap((channel) => nodes(channel.item)).map(ofRss);
  if (rdf) return nodes(rdf.item).map(ofRss);
  // An empty feed is one as well.
  return "feed" in root ? nodes(nodes(root.feed)[0]?.entry).map(ofAtom) : undefined;
}

/** A document type could bring names that grow without end, or that name files. */
const hasDocumentType = (text: string): boolean => /<!DOCTYPE/i.test(text.split(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->/).join(""));
/** What the first line of XML says its letters are. One that can be read this way is not UTF-16, whatever it says. */
function declared(bytes: Uint8Array): string | null {
  const label = /^\s*<\?xml[^>]*?\bencoding\s*=\s*["']([\w:.-]+)/i.exec(Buffer.from(bytes.subarray(0, 200)).toString("latin1"))?.[1];
  return label && !/^utf-?16/i.test(label) ? label : null;
}

const oneLine = (text: string, most: number) => firstOf(readable(text).replace(/\s+/g, " ").trim(), most);
function addressOf(text: string, base: string): string {
  const url = URL.parse(text.trim(), base);
  return url && text.trim() && /^https?:$/.test(url.protocol) && url.href.length <= longestAddress ? url.href : "";
}

function read({ bytes, charset, address, known }: FeedInput): ReadFeed {
  const text = decode(bytes, charset ?? declared(bytes), false).replace(/^\ufeff/, "").trim();
  if (!text.startsWith("{") && hasDocumentType(text)) return { ok: false, problem: "This feed has a document type, which is not read." };
  let found: Found[] | undefined;
  try { found = entriesOf(text); } catch { /* It is broken. */ }
  if (!found) return { ok: false, problem: notAFeed };
  const all = new Map(found.map((each) => [sha256(each.id).slice(0, 24), each]));
  if (!known) return { ok: true, ids: [...all.keys()], entries: [], more: false };
  const before = new Set(known);
  // Feeds have the newest first. Their own times say it better, when each has one.
  const fresh = [...all].filter(([id]) => !before.has(id)).reverse().map(([id, each]) => ({ id, each, at: Date.parse(each.at) }));
  if (fresh.every(({ at }) => !Number.isNaN(at))) fresh.sort((a, b) => a.at - b.at);
  const entries = fresh.slice(0, mostEntries).map(({ id, each }): FeedEntry => {
    const { title, author, address: link, text: body } = each.read();
    return { id, title: oneLine(title, longestTitle), author: oneLine(author, longestTitle), address: addressOf(link, address), text: firstOf(readable(body).trim(), longestText) };
  });
  return { ok: true, ids: [...all.keys()], entries, more: fresh.length > entries.length };
}

process.on("message", (message) => { process.send?.(read(message as FeedInput)); });
