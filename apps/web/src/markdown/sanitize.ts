import createSanitizer, { type Config } from "dompurify";
import { imageAsLink, mathBlockClass, mathClass, plainClass, safeLink } from "./parse.ts";

/** Everything a model writes passes through here before it reaches the page. Nothing returned can run or load anything. */

const forText = createSanitizer(window);
const forMath = createSanitizer(window);
const forDrawing = createSanitizer(window);

const textRules: Config = {
  ALLOWED_TAGS: [
    "a", "abbr", "b", "blockquote", "br", "caption", "code", "del", "details", "div", "dd", "dl", "dt", "em", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "ins", "kbd", "li", "mark", "ol", "p", "pre",
    "s", "samp", "small", "span", "strong", "sub", "summary", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "u", "ul", "var",
  ],
  ALLOWED_ATTR: ["href", "title", "align", "colspan", "rowspan", "start", "open", "class"],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
};
const ownClass = new RegExp(`^(${mathClass}|${mathBlockClass}|${plainClass}|language-[\\w+#.-]+)$`);

forText.addHook("uponSanitizeElement", (node, { tagName }) => {
  // A picture written as raw HTML becomes a link too. The template keeps the new markup inert.
  if (tagName !== "img" || !(node instanceof Element) || !node.parentNode) return;
  const template = document.createElement("template");
  template.innerHTML = imageAsLink(node.getAttribute("src") ?? "", node.getAttribute("alt") ?? "");
  const link = template.content.querySelector("a");
  if (link) secureLink(link);
  node.parentNode.insertBefore(template.content, node);
});
forText.addHook("uponSanitizeAttribute", (_node, data) => {
  // Model text must not borrow the interface's own styles and pass for part of it.
  if (data.attrName === "class" && !ownClass.test(data.attrValue)) data.keepAttr = false;
});
forText.addHook("afterSanitizeAttributes", (node) => {
  if (node instanceof HTMLAnchorElement) secureLink(node);
});

function secureLink(anchor: Element): void {
  const address = safeLink(anchor.getAttribute("href") ?? "");
  if (address === null) return anchor.removeAttribute("href");
  anchor.setAttribute("target", "_blank");
  anchor.setAttribute("rel", "noopener noreferrer");
  if (!anchor.getAttribute("title")) anchor.setAttribute("title", address);
}

/** A detached copy, ready to be put in the page as nodes; it is never turned back into text. */
export const sanitizeText = (html: string): DocumentFragment => forText.sanitize(html, { ...textRules, RETURN_DOM_FRAGMENT: true }) ?? new DocumentFragment();

/** Styles may position and size things, but not fetch anything. */
const fetches = /url\s*\(|image-set|image\s*\(|cross-fade|@import|expression|\\/i;
const localOnly = /url\s*\(\s*(["']?)#[\w-]+\1\s*\)/gi;
const stylesAreSafe = (css: string): boolean => !fetches.test(css.replace(localOnly, ""));

forMath.addHook("uponSanitizeAttribute", (_node, data) => {
  if (data.attrName === "style" && !stylesAreSafe(data.attrValue)) data.keepAttr = false;
  if (["href", "xlink:href", "src"].includes(data.attrName)) data.keepAttr = false;
});
export const sanitizeMath = (html: string): DocumentFragment =>
  forMath.sanitize(html, { USE_PROFILES: { html: true, mathMl: true, svg: true }, ADD_TAGS: ["semantics", "annotation"], FORBID_TAGS: ["style", "a", "img", "form", "input", "button"], RETURN_DOM_FRAGMENT: true }) ?? new DocumentFragment();

forDrawing.addHook("uponSanitizeElement", (node, { tagName }) => {
  if (tagName === "style" && node.textContent && !stylesAreSafe(node.textContent)) node.textContent = "";
});
forDrawing.addHook("uponSanitizeAttribute", (_node, data) => {
  const value = data.attrValue;
  if (["href", "xlink:href", "src"].includes(data.attrName)) data.keepAttr = value.startsWith("#");
  else if (!stylesAreSafe(value) && /style|fill|stroke|filter|mask|clip-path|marker/.test(data.attrName)) data.keepAttr = false;
});
export const sanitizeDrawing = (svg: string): DocumentFragment =>
  forDrawing.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, ADD_TAGS: ["style"], FORBID_TAGS: ["a", "image", "foreignObject", "script"], RETURN_DOM_FRAGMENT: true }) ?? new DocumentFragment();
