import type { WebSource } from "@newharness/protocol";
import { memo, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LinkRules } from "../conversation/link-dialog.tsx";
import { PageNumber } from "../conversation/web-sources.tsx";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { copyText, CopyButton } from "../ui/parts.tsx";
import { Diagram } from "./diagram.tsx";
import { drawLoaded, drawMath, hasMath } from "./math.ts";
import { type PagePlace, placePageNumbers, sourcesInOrder } from "./page-numbers.ts";
import { type Block, parseBlocks } from "./parse.ts";
import { sanitizeText } from "./sanitize.ts";

/** The pages of the web that a reply names by their numbers, and the conversation they were read in. */
type Named = { sources?: readonly WebSource[] | undefined; conversationId?: string | undefined };

/** Model or user text as sanitised Markdown. Finished blocks keep their nodes while the rest streams in. With `sources` the numbers of pages in it become buttons. */
export function Markdown({ text, streaming = false, sources, conversationId }: { text: string; streaming?: boolean } & Named) {
  const blocks = useMemo(() => parseBlocks(text, streaming), [text, streaming]);
  const shown = useMemo(() => (sources?.some(({ places }) => places) ? sourcesOfBlocks(blocks, sources) : undefined), [blocks, sources]);
  return (
    <div className="markdown">
      {blocks.map((block, index) =>
        block.type === "html" ? <HtmlBlock key={block.key} html={block.html} sources={sources} shown={shown?.[index]} conversationId={conversationId} /> : <CodeBlock key={block.key} text={block.text} language={block.language} complete={block.complete} />)}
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

const HtmlBlock = memo(function HtmlBlock({ html, sources, shown, conversationId = "" }: { html: string; shown?: readonly WebSource[] | undefined } & Named) {
  const element = useRef<HTMLDivElement>(null);
  const links = useRef<Link[]>([]);
  const rules = useContext(LinkRules);
  const [places, setPlaces] = useState(nowhere);
  useLayoutEffect(() => {
    const target = element.current;
    if (!target) return;
    let current = true;
    const content = sanitizeText(html);
    const found = sources?.length ? placePageNumbers(content, sources) : nowhere;
    setPlaces(found.length ? found : nowhere);
    prepare(content);
    links.current = [...content.querySelectorAll("a")].flatMap((link) => (link.hasAttribute("href") ? [{ link, now: link }] : []));
    const math = hasMath(content) && !drawLoaded(content);
    target.replaceChildren(content);
    if (math) void drawMath(target, () => current);
    return () => {
      current = false;
    };
  }, [html, sources]);
  // Before anything is painted, and on its own: another known address must not draw the text again, which would close what is open at its numbers.
  useLayoutEffect(() => askFirst(links.current, rules), [html, sources, rules]);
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

/** Code inside lists and quotes gets a copy button, and wide tables a box that scrolls and can be reached by keyboard. */
function prepare(content: DocumentFragment): void {
  for (const pre of content.querySelectorAll("pre")) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button button-quiet button-small nested-copy";
    button.textContent = strings.copy;
    const code = pre.textContent;
    button.addEventListener("click", () => void copyText(code).then((ok) => ok && (button.textContent = strings.copied)));
    const box = document.createElement("div");
    box.className = "nested-code";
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
    <figure className="code">
      <figcaption className="code-head">
        <span>{isDiagram ? strings.code.diagram : language || strings.code.text}</span>
        {isDiagram && complete && !failed && <Button look="quiet" small onClick={() => setShowSource(!showSource)}>{showSource ? strings.code.showDiagram : strings.code.showSource}</Button>}
        <CopyButton text={text} label={strings.code.copy} />
      </figcaption>
      {isDiagram && !complete && <p className="diagram-wait">{strings.code.waiting}</p>}
      {failed && <p className="diagram-wait">{strings.code.badDiagram}</p>}
      {drawn ? <Diagram source={text} onProblem={fail} /> : <pre tabIndex={0}><code>{text}</code></pre>}
    </figure>
  );
});
