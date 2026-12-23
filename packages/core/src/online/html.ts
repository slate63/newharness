import { tables, strikethrough } from "@joplin/turndown-plugin-gfm";
import { Readability } from "@mozilla/readability";
import { DOMParser } from "linkedom";
import TurndownService from "turndown";
import { visible } from "../built-in/words.ts";
import { readable } from "./characters.ts";
import { PageLinks, picture } from "./page-links.ts";

type PageNode = { nodeType: number; localName: string; data: string; textContent: string; outerHTML: string; firstChild: PageNode | null; nextSibling: PageNode | null; previousElementSibling: PageNode | null; parentNode: PageNode | null; getAttributeNames(): string[]; getAttribute(name: string): string | null };
type PageDocument = { body: PageNode; childNodes: PageNode[]; querySelector(selector: string): PageNode | null };
type Attributes = Record<string, string>;

const mostTags = 400_000, deepest = 400, widestCell = 20;
/** Taken out with all they hold. The second line is what a browser never shows as text. */
const dropped = new Set(["script", "style", "noscript", "template", "iframe", "object", "embed", "svg", "canvas", "input", "select", "button", "textarea", "dialog",
  "title", "meta", "link", "base", "noframes", "noembed", "datalist", "audio", "video", "rp", "param", "area", "wbr", "col", "colgroup", "frame"]);
const headings = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const codeBlocks = new Set(["pre", "xmp", "listing", "plaintext"]);
const tableParts = new Set(["table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td"]);
const blocks = new Set(["address", "article", "aside", "blockquote", "center", "dd", "div", "dl", "dt", "figcaption", "figure", "footer", "header", "hgroup", "li", "main", "nav", "ol", "p", "section", "ul", ...headings]);
const inline = new Set(["a", "abbr", "b", "bdi", "bdo", "big", "cite", "code", "data", "del", "dfn", "em", "font", "i", "ins", "kbd", "label", "mark", "q", "s", "samp", "small", "span", "strike", "strong", "sub", "sup", "time", "tt", "u", "var"]);
const otherBlocks = new Set(["details", "dir", "fieldset", "form", "legend", "menu", "option", "optgroup", "search", "summary"]);

const parse = (html: string) => new DOMParser().parseFromString(html, "text/html") as unknown as PageDocument;
const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Goes through all nodes without calling itself, because pages can be nested deeper than a call stack. `enter` says whether to look inside. */
function visit(page: PageDocument, enter: (node: PageNode) => boolean, leave: (node: PageNode) => void): void {
  // The parser gives a doctype no next node, so the nodes at the top come from the list.
  for (const top of page.childNodes) {
    let node: PageNode | null = top;
    while (node) {
      const inside = enter(node);
      if (inside && node.firstChild) { node = node.firstChild; continue; }
      if (inside) leave(node);
      while (node && node !== top && !node.nextSibling) { node = node.parentNode; if (node) leave(node); }
      node = node === top ? null : (node?.nextSibling ?? null);
    }
  }
}

/** By names in lower case, because the parser keeps them as the page writes them. The first of two counts, as in a browser. */
function attributesOf(node: PageNode): Attributes {
  const attributes: Attributes = Object.create(null) as Attributes;
  for (const name of node.getAttributeNames()) attributes[name.toLowerCase()] ??= node.getAttribute(name) ?? "";
  return attributes;
}

const isZero = (value: string) => Number.parseFloat(value) <= 0;
/** Whether one of the declarations hides the element, also when another one takes that back. */
function hidesItself(style: string): boolean {
  const plain = style.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, " ").replace(/\\([\da-f]{1,6})\s?/gi, (_whole, code: string) => { const point = Number.parseInt(code, 16); return point <= 0x10ffff ? String.fromCodePoint(point) : ""; }).replace(/\\/g, "").toLowerCase();
  return plain.split(";").some((declaration) => {
    const colon = declaration.indexOf(":"), name = declaration.slice(0, Math.max(colon, 0)).trim(), value = declaration.slice(colon + 1).replace(/!\s*important/, "").trim();
    if (name === "display") return value === "none";
    if (name === "visibility") return value === "hidden" || value === "collapse";
    if (name === "font") return /(?:^|\s)0(?:\.0*)?(?:[a-z]+|%)?(?:\s*\/|\s)/.test(value);
    return (name === "opacity" || name === "font-size") && isZero(value);
  });
}
const isHidden = (attributes: Attributes) => attributes["hidden"] !== undefined || attributes["aria-hidden"]?.trim().toLowerCase() === "true" || (attributes["style"] !== undefined && hidesItself(attributes["style"]));

function day(text: string | undefined): string | null {
  const found = /^\s*(\d{4}-\d\d-\d\d)(?!\d)/.exec(text ?? "")?.[1];
  return found && new Date(`${found}T00:00:00Z`).toJSON()?.startsWith(found) ? found : null;
}

type Facts = { title: string; published: string | null; time: string | null; data: string | null; base: string | undefined; hasScript: boolean; /** Tables that hold a part of the page and no figures. */ layout: Set<PageNode> };
/** What the page says about itself, and which of its tables only arrange it. */
function factsOf(page: PageDocument): Facts {
  const facts: Facts = { title: "", published: null, time: null, data: null, base: undefined, hasScript: false, layout: new Set() };
  const open: PageNode[] = [], wide = new Set<PageNode>();
  visit(page, (node) => {
    if (node.nodeType !== 1) return false;
    const name = node.localName, table = open.at(-1);
    if (table && (name === "table" || headings.has(name) || codeBlocks.has(name) || name === "blockquote")) facts.layout.add(table);
    if (table && (name === "td" || name === "th") && node.previousElementSibling) wide.add(table);
    if (name === "table") open.push(node);
    else if (name === "title") facts.title ||= oneLine(node.textContent);
    else if (name === "time") facts.time ??= day(attributesOf(node)["datetime"]);
    else if (name === "base") facts.base ??= attributesOf(node)["href"];
    else if (name === "meta") { const { property, name: key, content } = attributesOf(node); if ((property ?? key)?.toLowerCase() === "article:published_time") facts.published ??= day(content); }
    else if (name === "script") {
      facts.hasScript = true;
      if (/ld\+json/i.test(attributesOf(node)["type"] ?? "")) facts.data ??= day(/"datePublished"\s*:\s*"([^"]{0,40})"/.exec(node.textContent)?.[1]);
    }
    return name !== "svg" && name !== "template";
  }, (node) => { if (open.at(-1) === node) { open.pop(); if (!wide.has(node)) facts.layout.add(node); } });
  return facts;
}

/** Only arranges or colours. Its text, if somebody put one in, is named all the same, but not that of a style. */
const formatting = new Set(["meta", "link", "base", "col", "colgroup", "wbr"]);
/**
 * How a mail is written where it differs from a page. There is no list of addresses, so a link says where it leads.
 * For a person who has to agree to the mail, nothing goes missing in silence: what nobody would see is collected.
 */
class MailParts {
  readonly hidden: string[] = [];
  /** How many characters of the mail are shown in one way or another. */
  shown = 0;
  readonly #base: string | undefined;
  readonly #all: boolean;
  constructor(base: string | undefined, all: boolean) { this.#base = base; this.#all = all; }

  text(text: string): string { this.shown += text.length; return readable(this.#all ? visible(text) : text); }
  leaveOut(node: PageNode): void {
    if (!this.#all || (node.nodeType !== 1 && node.nodeType !== 8)) return;
    if (node.localName === "style" || (formatting.has(node.localName) && !node.textContent.trim())) return;
    this.hidden.push(this.text(node.nodeType === 8 ? `<!--${node.data}-->` : node.outerHTML));
  }
  link(address: string | undefined): string {
    const leads = address === undefined ? "" : this.#all ? this.text(address.trim()) : this.#host(address.trim());
    return leads && ` (${leads})`;
  }
  picture({ alt = "", src }: Attributes): string {
    if (!this.#all) return picture(alt);
    this.shown += alt.length;
    return `${picture(visible(alt)) || "[picture]"}${this.link(src)}`;
  }
  #host(address: string): string {
    const url = URL.parse(address, this.#base);
    if (url?.protocol !== "mailto:") return url?.host ?? "";
    const to = url.pathname.slice(0, 1000);
    try { return readable(decodeURIComponent(to)); } catch { return to; }
  }
}

/** Writes the page anew with only what a person sees: known elements, the few attributes used later, and full addresses. */
function visibleBody(page: PageDocument, layout: Set<PageNode>, links: PageLinks | MailParts): string {
  const mail = links instanceof MailParts ? links : null;
  const html: string[] = [], open: { close: string; code: boolean; data: boolean | null }[] = [];
  let inCode = false, /** Inside a table of figures, inside one that arranges the page, or in none. */ inData: boolean | null = null;
  const enter = (node: PageNode): boolean => {
    if (node.nodeType === 3) { html.push(escaped(mail ? mail.text(node.data) : readable(node.data))); return false; }
    if (node.nodeType !== 1 || dropped.has(node.localName)) { mail?.leaveOut(node); return false; }
    const name = node.localName, attributes = attributesOf(node);
    if (isHidden(attributes)) { mail?.leaveOut(node); return false; }
    const before = { code: inCode, data: inData };
    const element = (start: string, close: string): true => { const flat = open.length > deepest; html.push(flat ? "" : start); open.push({ close: flat ? " " : close, ...before }); return true; };
    const named = (tag: string, more = "") => element(`<${tag}${["id", "class", "role"].map((key) => (attributes[key] ? ` ${key}="${escaped(attributes[key].slice(0, 200))}"` : "")).join("")}${more}>`, `</${tag}>`);

    // Before all else, so that neither code nor deep nesting can hide where a link leads.
    if (mail && name === "a") { open.push({ close: escaped(mail.link(attributes["href"])), ...before }); return true; }
    if (mail && (name === "img" || name === "image")) { html.push(escaped(mail.picture(attributes))); return false; }
    if (name === "br") { html.push(inCode ? "\n" : "<br>"); return false; }
    if (inCode) return element("", blocks.has(name) || name === "tr" ? "\n" : "");
    if (codeBlocks.has(name)) { const result = element("<pre><code>", "</code></pre>"); inCode = open.length <= deepest + 1; return result; }
    if (name === "img" || name === "image") { if (attributes["alt"]?.trim()) html.push(`<img src="p" alt="${escaped(readable(attributes["alt"]))}">`); return false; }
    if (name === "hr") { html.push(inData ? "<br>" : "<hr>"); return false; }
    if (name === "table") inData = !layout.has(node);
    if (tableParts.has(name)) {
      if (!inData) return named("div");
      const span = Number(attributes["colspan"]);
      return named(name, (name === "td" || name === "th") && Number.isInteger(span) && span > 1 ? ` colspan="${Math.min(span, widestCell)}"` : "");
    }
    // A Markdown table has no room for a list, so its entries become lines of the cell.
    if (inData && (name === "ul" || name === "ol" || name === "dl")) return element("", "");
    if (inData && (name === "li" || name === "dt" || name === "dd")) return element(name === "li" ? "• " : "", "<br>");
    if (name === "a" && links instanceof PageLinks) { const address = attributes["href"] === undefined ? undefined : links.resolve(attributes["href"].trim()); return named("a", address === undefined ? "" : ` href="${escaped(address)}"`); }
    if (blocks.has(name) || inline.has(name)) return named(name);
    if (otherBlocks.has(name)) return named("div");
    return element("", " ");
  };
  visit(page, enter, () => { const last = open.pop(); if (last) { html.push(last.close); inCode = last.code; inData = last.data; } });
  return html.join("");
}

function toMarkdown(html: string, links: PageLinks | null): string {
  const service = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", hr: "---", emDelimiter: "*" });
  service.use([tables, strikethrough]);
  // The text of a mail stays as it was written: it is quoted, compared and copied.
  if (!links) service.escape = (text) => text;
  else service.addRule("numberedLink", { filter: "a", replacement: (words, node) => { const target = node.getAttribute("href"); return target ? links.write(words, target) : words; } });
  service.addRule("describedPicture", { filter: "img", replacement: (_words, node) => picture(node.getAttribute("alt") ?? "") });
  return service.turndown(html);
}

/** The page written anew, and what it says about itself. The nodes of the page are not kept, because they take many times the room of the text. */
function rewritten(html: string, address: string, number: number): { body: string; facts: Omit<Facts, "layout">; links: PageLinks } {
  const page = parse(html), { layout, ...facts } = factsOf(page), links = new PageLinks(address, number, facts.base);
  return { body: visibleBody(page, layout, links), facts, links };
}

/** The part of the page that holds the text, or the whole page when that part is small. A page without a title has its first visible heading as one. */
function mainPart(body: string, title: string): { html: string; title: string; length: number } {
  const page = parse(`<!doctype html><html><head><title>${escaped(title)}</title></head><body>${body}</body></html>`);
  const length = oneLine(page.body.textContent).length, heading = oneLine(page.querySelector("h1")?.textContent ?? "");
  const article = length < 500 ? null : new Readability(page as unknown as ConstructorParameters<typeof Readability>[0]).parse();
  const found = oneLine(article?.textContent ?? "").length;
  // When the text stands in a table, the library can turn the table itself into a plain block, and its cells would run together.
  const torn = /<div[^<>]*>\s*<(?:caption|thead|tbody|tfoot|tr|th|td)\b/i.test(article?.content ?? "");
  return { html: article?.content && !torn && found >= 500 && found >= length / 4 ? article.content : body, title: article?.title || title || heading, length };
}

function isTooLarge(html: string): boolean {
  let tags = 0;
  for (let at = html.indexOf("<"); at >= 0; at = html.indexOf("<", at + 1)) if (++tags > mostTags) return true;
  return false;
}

/** All of a mail as Markdown. With `all`, for a person who has to agree to it, also what nobody would see. Runs only in the process for pages. */
export function readMail(source: string, all: boolean): { ok: true; text: string } | { ok: false; problem: string } {
  if (isTooLarge(source)) return { ok: false, problem: "This mail is too large to be read here. Open it in your mail program." };
  const html = source.replace(/\r\n?/g, "\n"), page = parse(html), { layout, base } = factsOf(page), parts = new MailParts(base, all);
  const text = toMarkdown(visibleBody(page, layout, parts), null);
  if (!all) return { ok: true, text };
  const rest = html.length - parts.shown;
  return { ok: true, text: [text, ...(parts.hidden.length ? [`Hidden in the mail:\n${parts.hidden.join("\n")}`] : []), ...(rest > 0 ? [`${rest} characters of formatting are not shown.`] : [])].join("\n\n") };
}

/** The main text of an HTML page as Markdown. Runs only in the process for pages. */
export function readHtml(html: string, address: string, number: number): { ok: true; title: string; date: string | null; text: string; links: string[] } | { ok: false; problem: string } {
  if (isTooLarge(html)) return { ok: false, problem: "This page is too large to read." };
  const { body, facts, links } = rewritten(html, address, number), main = mainPart(body, facts.title);
  if (main.length < 200 && facts.hasScript) return { ok: false, problem: "This page shows its text only with scripts, which are not run here." };
  return { ok: true, title: main.title, date: facts.published ?? facts.time ?? facts.data, text: toMarkdown(main.html, links), links: links.addresses };
}
