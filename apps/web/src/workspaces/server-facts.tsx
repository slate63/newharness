import type { WorkspaceServer } from "@newharness/protocol";
import { useId } from "react";
import { strings } from "../strings.ts";

const words = strings.files.servers;

/** What a server is called once it is added, as the server's sentences call it too. One without a draft has only the key of the file, which can hold anything. */
export const nameOf = ({ key, draft }: WorkspaceServer): string => draft?.name ?? (key.slice(0, 200).replace(/[^\w .-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 60) || "MCP server");

/** All that would be started or reached, as the server says it, and what was agreed to before if that was something else. */
export function ServerFacts({ server: { state, consent, agreed, draft } }: { server: WorkspaceServer }) {
  if (!consent) return null;
  const isAnother = state !== "added" && agreed !== "";
  // One that is blocked can be the very same as before: then only this computer or this workspace changed.
  const isHidden = (state === "changed" || state === "declined") && isAnother && agreed === consent;
  return (
    <>
      {isAnother && agreed !== consent ? <><Text label={words.before} text={agreed} /><Text label={words.now} text={consent} /></> : <pre className="subject" tabIndex={0}><code>{consent}</code></pre>}
      {isHidden && <p>{words.hiddenChange}</p>}
      {draft?.transport.type === "program" && state !== "blocked" && <p className="help">{words.writes}</p>}
    </>
  );
}

function Text({ label, text }: { label: string; text: string }) {
  const id = useId();
  return <div><p className="card-label" id={id}>{label}</p><pre className="subject" tabIndex={0} role="group" aria-labelledby={id}><code>{text}</code></pre></div>;
}
