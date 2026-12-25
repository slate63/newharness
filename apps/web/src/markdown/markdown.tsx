import type { WebSource } from "@newharness/protocol";
import { Fragment, memo, type ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Code } from "../code/code.tsx";
import { LinkRules } from "../conversation/link-dialog.tsx";
import { PageNumber } from "../conversation/web-sources.tsx";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { copyText, CopyButton } from "../ui/parts.tsx";
import { Diagram } from "./diagram.tsx";
import { drawLoaded, drawMath, hasMath } from "./math.ts";
import { NestedCode } from "./nested-code.ts";
import { type PagePlace, placePageNumbers, sourcesInOrder } from "./page-numbers.ts";
import { type Block, mathBlockClass, mathClass } from "./parse.ts";
import { sanitizeText } from "./sanitize.ts";
import { useBlocks } from "./use-blocks.ts";

/** The pages of the web that a reply names by their numbers, and the conversation they were read in. */
type Named = { sources?: readonly WebSource[] | undefined; conversationId?: string | undefined };

/** What opens the file of the conversation that a text names exactly, if there is one. */
export type OnFile = (name: string) => (() => void) | null;

/** Model or user text as sanitised Markdown. Finished blocks keep their nodes while the rest streams in. With `sources` the numbers of pages in it become buttons, and with `onFile` the files it names. `beside` gives what stands beside each block. */
export function Markdown({ text, streaming = false, sources, conversationId, onFile, beside }: { text: string; streaming?: boolean; onFile?: OnFile | undefined; beside?: ((index: number) => ReactNode) | undefined } & Named) {
  const blocks = useBlocks(text, streaming);
  const shown = useMemo(() => (sources?.some(({ places }) => places) ? sourcesOfBlocks(blocks, sources) : undefined), [blocks, sources]);
  return (
    <div className={beside ? "markdown markdown-beside" : "markdown"}>
      {blocks.map((block, index) => (
        <Fragment key={block.key}>
          {block.type === "html" ? <HtmlBlock html={block.html} growing={streaming && index === blocks.length - 1} sources={sources} shown={shown?.[index]} conversationId={conversationId} onFile={onFile} /> : <CodeBlock text={block.text} language={block.language} complete={block.complete} />}
          {beside?.(index)}
        </Fragment>
      ))}
    </div>
  );
}

/** For each block what its numbers of pages show, in their order. Which one is meant can only be counted over the whole text. */
function sourcesOfBlocks(blocks: readonly Block[], sources: readonly WebSource[]): WebSource[][] {
  const numbers = blocks.map((block) => (block.type === "html" ? placePageNumbers(sanitizeText(block.html), sources).map(({ source }) => source.number) : []));
  const inOrder = sourcesInOrder(numbers.flat(), sources);
  let from = 0;
  return numbers.map(({ length }) => inOrder.slice(from, (from += length)));
}

const nowhere: PagePlace[] = [];

const HtmlBlock = memo(function HtmlBlock({ html, growing, sources, shown, conversationId = "", onFile }: { html: string; growing: boolean; shown?: readonly WebSource[] | undefined; onFile?: OnFile | undefined } & Named) {
  const element = useRef<HTMLDivElement>(null);
  const links = useRef<Link[]>([]);
  const names = useRef<FileName[]>([]);
  const nested = useRef<NestedCode[]>([]);
  const rules = useContext(LinkRules);
  const [places, setPlaces] = useState(nowhere);
  useLayoutEffect(() => {
    const target = element.current;
    if (!target) return;
    let current = true;
    const content = sanitizeText(html);
    const found = sources?.length ? placePageNumbers(content, sources) : nowhere;
    setPlaces(found.length ? found : nowhere);
    prepare(content, nested.current);
    links.current = [...content.querySelectorAll("a")].flatMap((link) => (link.hasAttribute("href") ? [{ link, now: link }] : []));
    names.current = fileNames(content);
    const math = hasMath(content) && !drawLoaded(content);
    target.replaceChildren(content);
    if (math) void drawMath(target, () => current);
    return () => {
      current = false;
    };
  }, [html, sources]);
  useEffect(() => nested.current.forEach((code) => code.want(growing)), [html, sources, growing]);
  useEffect(() => () => nested.current.forEach((code) => code.stop()), []);
  // Before anything is painted, and on its own: another known address must not draw the text again, which would close what is open at its numbers.
  useLayoutEffect(() => askFirst(links.current, rules), [html, sources, rules]);
  // The same for files, whose list arrives after the text and grows with every step.
  useLayoutEffect(() => openFiles(names.current, onFile), [html, sources, onFile]);
  return <><div ref={element} className="markdown-block" />{places.map(({ holder, source }, index) => createPortal(<PageNumber conversationId={conversationId} source={shown?.[index] ?? source} />, holder, String(index)))}</>;
});

/** A link of the text, and what stands in its place now: itself, or the button that asks first. */
type Link = { link: HTMLElement; now: HTMLElement };

/** Each link that is not known becomes a button without an address in the page, so that no middle click, menu or dragging gets past the question. One that has become known is a link again. */
function askFirst(links: Link[], rules: LinkRules): void {
  for (const each of links) {
    const address = each.link.getAttribute("href") ?? "";
    let next = each.link;
    if (rules && !rules.known(address)) {
      const button = each.now instanceof HTMLButtonElement ? each.now : document.createElement("button");
      button.type = "button";
      button.className = "link-button";
      button.title = address;
      button.onclick = () => rules.ask(address);
      next = button;
    }
    if (next === each.now) continue;
    next.append(...each.now.childNodes);
    each.now.replaceWith(next);
    each.now = next;
  }
}

/** A place in the text that may name a file, and the button around it while it does. */
type FileName = { element: HTMLElement; names: string[]; button: HTMLButtonElement | null };

/** Code in a line, and links that lead to no address. */
function fileNames(content: DocumentFragment): FileName[] {
  return [...content.querySelectorAll<HTMLElement>("code, a[title]:not([href])")].flatMap((element) => {
    if (element.closest("pre, summary") || element.parentElement?.closest("a")) return [];
    if (element.localName === "code") return [{ element, names: [element.textContent], button: null }];
    return [{ element, names: [element.title, decoded(element.title)], button: null }];
  });
}
/** In a link a space is often written as %20. */
function decoded(address: string): string {
  try { return decodeURIComponent(address); } catch { return address; }
}

function openFiles(places: FileName[], onFile: OnFile | undefined): void {
  for (const place of places) {
    const { element, names } = place;
    const open = onFile ? (names.map(onFile).find((found) => found !== null) ?? null) : null;
    if (open && !place.button) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "link-button";
      button.title = strings.files.openNamed;
      element.replaceWith(button);
      button.append(element);
      place.button = button;
    }
    if (open && place.button) place.button.onclick = open;
    if (!open && place.button) {
      place.button.replaceWith(element);
      place.button = null;
    }
  }
}

/** What takes the direction of its own writing, because one answer can hold both. A list decides as a whole, so its bullets stand on one side, and so does a table, so that its columns follow each other as they are read. */
const written = "p, h1, h2, h3, h4, h5, h6, ul, ol, table, dt, dd, summary";
/** Code and formulas stay left to right, and do not count when the direction of the text around them is found. */
const leftToRight = `pre, code, kbd, samp, .${mathClass}, .${mathBlockClass}`;

/** Code inside lists and quotes gets a copy button and the colours that `nested` knows for it, and wide tables a box that scrolls and can be reached by keyboard. Each piece of text gets its direction. */
function prepare(content: DocumentFragment, nested: NestedCode[]): void {
  for (const piece of content.querySelectorAll<HTMLElement>(written)) {
    // A paragraph in a list or a table follows that, which could not see its text otherwise.
    if (piece.localName !== "p" || !piece.closest("li, table")) piece.dir = "auto";
  }
  for (const code of content.querySelectorAll<HTMLElement>(leftToRight)) code.dir = "ltr";
  // Code that holds other elements was written as HTML and stays as it is.
  const codes = [...content.querySelectorAll<HTMLElement>("pre > code")].filter((code) => !code.childElementCount);
  codes.forEach((code, index) => (nested[index] ??= new NestedCode()).show(code));
  for (const gone of nested.splice(codes.length)) gone.stop();
  for (const pre of content.querySelectorAll("pre")) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button button-quiet button-small nested-copy";
    button.textContent = strings.copy;
    const code = pre.textContent;
    button.addEventListener("click", () => void copyText(code).then((ok) => ok && (button.textContent = strings.copied)));
    const box = document.createElement("div");
    box.className = "nested-code";
    box.dir = "ltr";
    pre.tabIndex = 0;
    pre.replaceWith(box);
    box.append(button, pre);
  }
  for (const table of content.querySelectorAll("table")) {
    const box = document.createElement("div");
    box.className = "table-box";
    box.tabIndex = 0;
    box.setAttribute("role", "region");
    box.setAttribute("aria-label", strings.code.table);
    table.replaceWith(box);
    box.append(table);
  }
}

const CodeBlock = memo(function CodeBlock({ text, language, complete }: { text: string; language: string; complete: boolean }) {
  const isDiagram = language === "mermaid";
  const [showSource, setShowSource] = useState(false);
  const [failed, setFailed] = useState(false);
  const fail = useCallback(() => setFailed(true), []);
  const drawn = isDiagram && complete && !showSource && !failed;
  return (
    <figure className="code" dir="ltr">
      <figcaption className="code-head">
        <span>{isDiagram ? strings.code.diagram : language || strings.code.text}</span>
        {isDiagram && complete && !failed && <Button look="quiet" small onClick={() => setShowSource(!showSource)}>{showSource ? strings.code.showDiagram : strings.code.showSource}</Button>}
        <CopyButton text={text} label={strings.code.copy} />
      </figcaption>
      {isDiagram && !complete && <p className="diagram-wait">{strings.code.waiting}</p>}
      {failed && <p className="diagram-wait">{strings.code.badDiagram}</p>}
      {drawn ? <Diagram source={text} onProblem={fail} /> : <pre tabIndex={0}><code><Code text={text} language={language} growing={!complete} /></code></pre>}
    </figure>
  );
});
