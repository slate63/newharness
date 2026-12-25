import type { HookAction, Result } from "@newharness/protocol";
import { useState } from "react";
import { tryHook } from "../state/hooks.ts";
import { useStore } from "../state/store.ts";
import { workspaces } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { SelectField } from "../ui/field.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";

const words = strings.hooks;

/** Does it once with something made up. `prepare` saves first where that is needed, and gives the id. */
export function TryIt({ kind, label, blocked, prepare }: { kind: HookAction["kind"]; label: string; blocked: string | null; prepare: () => Promise<string> }) {
  const trusted = (useStore(workspaces, ({ list }) => list) ?? []).filter((each) => each.trusted);
  const [workspaceId, setWorkspaceId] = useState("");
  const [answer, setAnswer] = useState<Result<"hooks.try"> | null>(null);
  const [problem, attemptHere] = useAttemptHere();
  const isCommand = kind === "command";
  const run = (): Promise<unknown> => attemptHere(async () => {
    setAnswer(null);
    const id = await prepare();
    setAnswer(await tryHook({ id, ...(isCommand && { workspaceId }) }));
  });
  return (
    <div className="hook-try">
      {isCommand && (
        <SelectField label={words.tryIn} value={workspaceId} onChange={setWorkspaceId}>
          <option value="">{words.choosePlace}</option>
          {trusted.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </SelectField>
      )}
      <ActionButton blocked={blocked ?? (isCommand && !workspaceId ? words.noPlace : null)} busyLabel={words.trying} action={run}>{label}</ActionButton>
      <div role="status">
        {answer && (
          <Notice tone={answer.ok ? "info" : "warn"}>
            <strong>{answer.ok ? words.worked(answer.seconds) : words.failed}</strong>
            <pre className="hook-said" dir="auto"><code>{answer.text || words.saidNothing}</code></pre>
          </Notice>
        )}
      </div>
      {problem}
    </div>
  );
}
