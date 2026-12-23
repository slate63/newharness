import "../styles/web.css";
import { strings } from "../strings.ts";
import { Icon } from "../ui/icons.tsx";
import { Badge } from "../ui/parts.tsx";
import { argument, runFacts } from "./describe-call.ts";
import type { ToolUse } from "./history.ts";
import { sentenceOf, webFacts, type PageFacts } from "./web-call.ts";

const words = strings.web.row;

/** A search of the web or a page of it: one line that opens to the pages, with what became of each. */
export function WebRow({ use, running, waiting }: { use: ToolUse; running: boolean; waiting: boolean }) {
  const { call, result } = use;
  const facts = webFacts(result?.body.detail);
  const sentence = sentenceOf(call, facts, running);
  const query = argument(call, "query");
  return (
    <details className="tool">
      <summary>
        <Icon name="globe" size={16} />
        <span className="web-sentence" title={sentence}>{sentence}</span>
        {running ? <Badge tone={waiting ? "warn" : "accent"}>{waiting ? strings.tools.waiting : strings.tools.running}</Badge>
          : result && !result.body.ok ? (runFacts(result.body.detail).notAllowed ? <Badge tone="warn">{strings.tools.notAllowed}</Badge> : <Badge tone="danger">{strings.tools.failed}</Badge>)
            : result && <span className="visually-hidden">{strings.tools.ok}</span>}
      </summary>
      <div className="tool-body web-body">
        {query && <p>{words.words(query)}</p>}
        {facts && facts.pages.length > 0 && <ul className="web-pages" aria-label={words.pages}>{facts.pages.map((page) => <PageLine key={page.number} page={page} />)}</ul>}
        {!facts && (result ? <p className="pre-line">{result.body.text}</p> : !running && <p className="help">{strings.tools.noResult}</p>)}
      </div>
    </details>
  );
}

/** The title and the problem can hold words of the site. */
export function PageLine({ page: { number, site, title, state, problem } }: { page: PageFacts }) {
  return (
    <li>
      <p className="web-page"><span className="help">[{number}]</span><strong>{site}</strong><Badge tone={state === "failed" ? "warn" : "plain"}>{words.states[state]}</Badge></p>
      {title && <p><bdi>{title}</bdi></p>}
      {problem && <p className="help"><bdi>{problem}</bdi></p>}
    </li>
  );
}
