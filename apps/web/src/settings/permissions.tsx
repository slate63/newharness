import type { ApprovalRule } from "@newharness/protocol";
import { useCallback, useEffect, useState } from "react";
import { attempt, call, explain } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { formatWhen } from "../ui/format.ts";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";
import { Part } from "./part.tsx";

const words = strings.permissions;

export function PermissionSettings() {
  const [state, setState] = useState<{ rules: ApprovalRule[] | null; problem: string | null }>({ rules: null, problem: null });
  const load = useCallback(() => {
    call("permissions.rules", {}).then((rules) => setState({ rules, problem: null }), (error: unknown) => setState({ rules: null, problem: explain(error) }));
  }, []);
  useEffect(load, [load]);
  const remove = (id: string): Promise<unknown> => attempt(async () => { await call("permissions.removeRule", { id }); load(); });
  return (
    <Part title={words.title} help={words.help}>
      {state.problem && <Notice tone="error" action={<Button small onClick={load}>{strings.retry}</Button>}>{state.problem}</Notice>}
      {!state.rules && !state.problem && <Loading />}
      {state.rules?.length === 0 && <p className="empty">{words.empty}</p>}
      <ul className="rows">
        {state.rules?.map((rule) => (
          <li key={rule.id} className="row-card">
            <div className="row-main"><p className="download-name"><code>{rule.rule}</code></p><p className="facts"><span>{rule.workspace}</span><span>{words.added(formatWhen(rule.createdAt))}</span></p></div>
            <ActionButton small aria-label={words.remove(rule.rule)} action={() => remove(rule.id)}>{strings.remove}</ActionButton>
          </li>
        ))}
      </ul>
    </Part>
  );
}
