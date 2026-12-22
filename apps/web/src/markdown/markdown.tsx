import { memo, useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { copyText, CopyButton } from "../ui/parts.tsx";
import { Diagram } from "./diagram.tsx";
import { drawLoaded, drawMath, hasMath } from "./math.ts";
import { parseBlocks } from "./parse.ts";
import { sanitizeText } from "./sanitize.ts";

/** Model or user text as sanitised Markdown. Finished blocks keep their nodes while the rest streams in. */
export function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const blocks = useMemo(() => parseBlocks(text, streaming), [text, streaming]);
  return (
    <div className="markdown">
      {blocks.map((block) =>
        block.type === "html" ? <HtmlBlock key={block.key} html={block.html} /> : <CodeBlock key={block.key} text={block.text} language={block.language} complete={block.complete} />)}
    </div>
  );
}

const HtmlBlock = memo(function HtmlBlock({ html }: { html: string }) {
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const target = element.current;
    if (!target) return;
    let current = true;
    const content = sanitizeText(html);
    prepare(content);
    const math = hasMath(content) && !drawLoaded(content);
    target.replaceChildren(content);
    if (math) void drawMath(target, () => current);
    return () => {
      current = false;
    };
  }, [html]);
  return <div ref={element} className="markdown-block" />;
});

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
