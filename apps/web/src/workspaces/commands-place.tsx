import type { Workspace } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { Part } from "../settings/part.tsx";
import { attempt, call } from "../state/calls.ts";
import { computers, loadComputers } from "../state/devices.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { changeWorkspace } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { SelectField } from "../ui/field.tsx";

const words = strings.commands;

/** The computer that commands of a workspace run on, as it is now. Null: this server. */
export function useChosen({ commandsOn, commands }: Workspace): { id: string; name: string; online: boolean } | null {
  const known = useStore(computers, (list) => list?.find(({ id }) => id === commandsOn));
  if (!commandsOn) return null;
  return known ?? commands?.device ?? { id: commandsOn, name: words.notUsable, online: false };
}

/** Where the commands of agents in this workspace run. Shown when there is a choice. Names of computers are text from people. */
export function CommandsPlace({ workspace }: { workspace: Workspace }) {
  const { id, offered, held } = workspace;
  const isFixed = offered !== undefined || held !== undefined;
  const list = useStore(computers);
  const chosen = useChosen(workspace);
  /** Null: nothing is being asked. */
  const [asking, setAsking] = useState<{ to: { id: string; name: string } | null } | "clear" | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!isFixed) void attempt(loadComputers, () => undefined); }, [isFixed]);
  // The files of an offered folder lie on the server's machine and those of a linked one on a computer, and so do its commands.
  const usable = isFixed ? [] : (list ?? []).filter(({ abilities }) => abilities.includes("commands"));
  if (!chosen && usable.length === 0) return null;
  const others = chosen && !usable.some((each) => each.id === chosen.id) ? [...usable, chosen] : usable;
  const leaves = chosen && (chosen.online ? words.copyGoes(chosen.name) : words.copyLater(chosen.name));
  const run = async (work: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    await work();
    setBusy(false);
    setAsking(null);
  };
  const move = (to: string | null) => run(() => changeWorkspace(call("workspaces.update", { id, commandsOn: to })));
  const clear = () => run(() => attempt(async () => {
    await call("workspaces.clearCopy", { id });
    if (chosen) showToast("info", chosen.online ? words.cleared : words.clearsLater(chosen.name));
  }));
  const to = asking !== null && asking !== "clear" ? asking.to : null;
  return (
    <Part title={words.place} help={words.placeHelp}>
      <SelectField label={words.placeLabel} value={chosen?.id ?? ""} onChange={(next) => setAsking({ to: others.find((each) => each.id === next) ?? null })}>
        <option value="">{words.here}</option>
        {others.map(({ id: each, name, online }) => <option key={each} value={each}>{online ? name : words.notConnected(name)}</option>)}
      </SelectField>
      {chosen && <div className="row-actions"><Button small needsServer onClick={() => setAsking("clear")}>{words.clear(chosen.name)}</Button></div>}
      {asking === "clear" && chosen && <ConfirmDialog danger busy={busy} title={words.clearTitle(chosen.name)} text={chosen.online ? words.clearText : `${words.clearText} ${words.clearsLater(chosen.name)}`} action={words.clear(chosen.name)} onClose={() => setAsking(null)} onConfirm={() => void clear()} />}
      {asking !== null && asking !== "clear" && (
        <ConfirmDialog busy={busy} title={to ? words.moveTitle(to.name) : words.backTitle} text={to ? words.moveText(to.name) : words.backText} action={to ? words.move(to.name) : words.back} onClose={() => setAsking(null)} onConfirm={() => void move(to?.id ?? null)}>
          {leaves && <p>{leaves}</p>}
        </ConfirmDialog>
      )}
    </Part>
  );
}
