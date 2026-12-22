import { useEffect, useMemo, useState } from "react";
import { askWithKey, getApiDescription } from "../protocol-client.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { TextArea, TextField } from "../ui/field.tsx";
import { Badge, CopyButton, Loading, Notice } from "../ui/parts.tsx";
import { type Answer, type ApiDocument, type Entry, type Row, type Schema, bodyProblem, cleanKey, curlOf, entriesOf, groupsOf, keyProblem, rowsOf, send, skeletonOf } from "./api-reference.ts";
import { Part } from "./part.tsx";

const words = strings.api;
const address = "/api/v1/openapi.json";
const isDocument = (value: unknown): value is ApiDocument => typeof value === "object" && value !== null && "paths" in value;
const problems = { "not-json": words.notJson, "not-object": words.notObject } as const;

/** Every method a key can use, to read and to try. The key is held here and nowhere else, so it is gone when this part is. */
export function ApiReference() {
  const [state, setState] = useState<{ document: ApiDocument | null; failed: boolean }>({ document: null, failed: false });
  const [filter, setFilter] = useState("");
  const [key, setKey] = useState("");
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let wanted = true;
    getApiDescription().then((document) => { if (wanted) setState(isDocument(document) ? { document, failed: false } : { document: null, failed: true }); }, () => { if (wanted) setState({ document: null, failed: true }); });
    return () => { wanted = false; };
  }, [attempt]);
  const retry = (): void => { setState({ document: null, failed: false }); setAttempt((before) => before + 1); };
  const entries = useMemo(() => (state.document ? entriesOf(state.document) : []), [state.document]);
  const schemas = useMemo(() => state.document?.components?.schemas ?? {}, [state.document]);
  const groups = useMemo(() => groupsOf(entries, ""), [entries]);
  // What the filter leaves out is hidden, not taken away: a request being written, or one on its way, stays as it is.
  const found = useMemo(() => new Set(groupsOf(entries, filter).flatMap((group) => group.entries.map((entry) => entry.id))), [entries, filter]);
  const filtering = filter.trim() !== "";
  return (
    <Part title={words.reference} help={words.referenceHelp}>
      {state.failed && <Notice tone="error" action={<Button small onClick={retry}>{strings.retry}</Button>}>{words.loadProblem}</Notice>}
      {!state.document && !state.failed && <Loading />}
      {state.document && (
        <>
          <div className="grid-two api-tools">
            <TextField label={words.filter} type="search" value={filter} onChange={setFilter} autoComplete="off" spellCheck={false} />
            <div className="api-key">
              <TextField label={words.tryKey} help={words.tryKeyHelp} problem={keyProblem(cleanKey(key)) ? words.oddKey : null} type="password" value={key} onChange={setKey} autoComplete="off" spellCheck={false} data-1p-ignore data-lpignore="true" />
              {key && <Button small onClick={() => setKey("")}>{words.forget}</Button>}
            </div>
          </div>
          {found.size === 0 && <p className="empty">{words.noMatch}</p>}
          {groups.map((group) => (
            <details
              key={group.tag} className="api-group" hidden={!group.entries.some((entry) => found.has(entry.id))} open={filtering || opened.has(group.tag)}
              onToggle={(event) => {
                const open = event.currentTarget.open;
                // While a filter holds every group open, opening is not the person's doing.
                if (!filtering && open !== opened.has(group.tag)) setOpened((before) => { const next = new Set(before); if (open) next.add(group.tag); else next.delete(group.tag); return next; });
              }}
            >
              <summary><span className="api-group-name">{group.tag}</span> <span className="help">{words.methods(group.entries.filter((entry) => found.has(entry.id)).length)}</span></summary>
              <ul className="rows">{group.entries.map((entry) => <Method key={entry.id} entry={entry} schemas={schemas} apiKey={cleanKey(key)} hidden={!found.has(entry.id)} />)}</ul>
            </details>
          ))}
          <p className="help">{words.describedBefore}<a href={address} target="_blank" rel="noreferrer">{words.described}</a>{words.describedAfter}</p>
        </>
      )}
    </Part>
  );
}

function Method({ entry, schemas, apiKey, hidden }: { entry: Entry; schemas: Record<string, Schema>; apiKey: string; hidden: boolean }) {
  // What is inside is made when it is first looked at, and then kept, so that a request being written is not lost by closing it.
  const [seen, setSeen] = useState(false);
  return (
    <li hidden={hidden}>
      <details className="api-method" onToggle={(event) => { if (event.currentTarget.open) setSeen(true); }}>
        <summary>
          <code>{entry.id}</code> {entry.sendable ? <Badge tone={entry.changes ? "warn" : "plain"}>{entry.changes ? words.changing : words.reading}</Badge> : <Badge>{words.listedOnly}</Badge>}
        </summary>
        {seen && <MethodBody entry={entry} schemas={schemas} apiKey={apiKey} />}
      </details>
    </li>
  );
}

function MethodBody({ entry, schemas, apiKey }: { entry: Entry; schemas: Record<string, Schema>; apiKey: string }) {
  const values = useMemo(() => rowsOf(entry.params, schemas), [entry, schemas]);
  const answers = useMemo(() => rowsOf(entry.result, schemas), [entry, schemas]);
  return (
    <div className="api-method-body">
      <p>{entry.description}</p>
      <p className="facts"><span className="mono">{entry.verb.toUpperCase()} {entry.path}</span>{entry.inAddress.length > 0 && <span>{words.inAddress(entry.inAddress.join(", "))}</span>}</p>
      {entry.sendable && <Fields title={words.values} rows={values} empty={words.noValues} />}
      <Fields title={words.answer} rows={answers} empty={words.noAnswerValues} />
      {entry.sendable && <Try entry={entry} schemas={schemas} apiKey={apiKey} />}
    </div>
  );
}

function Fields({ title, rows, empty }: { title: string; rows: Row[]; empty: string }) {
  return (
    <div className="api-fields">
      <h3>{title}</h3>
      {rows.length === 0 ? <p className="help">{empty}</p> : (
        <div className="table-box" tabIndex={0} role="region" aria-label={title}>
          <table>
            <thead><tr><th scope="col">{words.field}</th><th scope="col">{words.kind}</th><th scope="col">{words.needed}</th><th scope="col">{words.notes}</th></tr></thead>
            <tbody>
              {rows.map((row, index) => (
                // A list of fields never changes its order, and names repeat at different depths.
                <tr key={index}>
                  <td className={`mono api-depth-${Math.min(row.depth, 6)}`}>{row.name}</td><td>{row.kind}</td><td>{row.required ? words.required : words.optional}</td><td>{row.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Try({ entry, schemas, apiKey }: { entry: Entry; schemas: Record<string, Schema>; apiKey: string }) {
  const [body, setBody] = useState(() => skeletonOf(entry, schemas));
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const wrong = bodyProblem(body);
  const blocked = busy ? words.sending : !apiKey ? words.needsKey : keyProblem(apiKey) ? words.oddKey : wrong ? problems[wrong] : null;
  const run = async (): Promise<void> => {
    setAsking(false);
    setBusy(true);
    setAnswer(null);
    setAnswer(await send(entry, apiKey, body, askWithKey));
    setBusy(false);
  };
  return (
    <div className="api-try">
      <TextArea label={words.request} className="mono" rows={Math.min(14, Math.max(3, body.split("\n").length))} value={body} onChange={setBody} problem={wrong ? problems[wrong] : null} spellCheck={false} autoComplete="off" autoCapitalize="off" />
      <div className="row-actions">
        <Button look="primary" blocked={blocked} onClick={() => (entry.changes ? setAsking(true) : void run())}>{busy ? words.sending : words.send}</Button>
        <CopyButton text={curlOf(location.origin, entry, body)} label={words.copyCurl} />
      </div>
      <div className="api-result" aria-live="polite">
        {answer && "problem" in answer && <Notice tone="error">{answer.problem ? words.noAnswer(answer.problem) : strings.errors.disconnected}</Notice>}
        {answer && "status" in answer && (
          <>
            <p><Badge tone={answer.status < 400 ? "ok" : "danger"}>{words.status(answer.status, answer.milliseconds)}</Badge></p>
            {answer.cut && <p className="help">{words.cut}</p>}
            {answer.text && <pre className="subject api-answer" tabIndex={0} aria-label={words.answer}><code>{answer.text}</code></pre>}
          </>
        )}
      </div>
      {asking && <ConfirmDialog danger title={words.sendTitle(entry.id)} text={words.sendText} action={words.sendAction} onClose={() => setAsking(false)} onConfirm={() => void run()} />}
    </div>
  );
}
