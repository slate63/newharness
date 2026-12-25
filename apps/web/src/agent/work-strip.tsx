import type { BackgroundCommand, TodoItem } from "@newharness/protocol";
import { useState } from "react";
import { PortButton, PortOffers } from "../panel/preview-ports.tsx";
import { attempt, call } from "../state/calls.ts";
import { conversations } from "../state/conversations.ts";
import { programBlock } from "../state/previews.ts";
import { useStore } from "../state/store.ts";
import { useWorkspace } from "../state/workspaces.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Icon } from "../ui/icons.tsx";
import { ActionButton, Badge } from "../ui/parts.tsx";
import { OutputDialog } from "./output-dialog.tsx";

const words = strings.agent;

/** What the work waits for, and the task list and the commands in the background, folded to one line above the message box. */
export function WorkStrip({ id, todo, background, saving }: { id: string; todo: TodoItem[]; background: BackgroundCommand[]; saving: boolean }) {
  const [shown, setShown] = useState<string | null>(null);
  const workspaceId = useStore(conversations, ({ byId }) => byId[id]?.workspaceId ?? null);
  const running = background.filter((each) => each.running);
  // One that was stopped has no exit code. Whoever stopped it is done with it.
  const listed = [...running, ...background.filter((each) => !each.running && each.exitCode !== null)];
  const output = background.find((each) => each.handle === shown);
  if (!saving && todo.length === 0 && listed.length === 0 && !output) return null;
  const done = todo.filter((item) => item.state === "done").length;
  const doing = todo.find((item) => item.state === "doing");
  return (
    <div className="work-strip">
      {saving && <p className="live-line" role="status"><span className="spinner" aria-hidden="true" />{strings.commands.saving}</p>}
      {todo.length > 0 && (
        <details>
          <summary><strong>{words.tasks(done, todo.length)}</strong>{doing && <span className="one-line">{doing.text}</span>}</summary>
          <ol className="tasks">
            {todo.map((item, index) => (
              // The list is replaced as a whole, so the position is all that identifies a line.
              <li key={index} className={`task task-${item.state}`}><span className="task-mark" aria-hidden="true">{item.state === "done" && <Icon name="check" size={12} />}</span><span>{item.text}<span className="visually-hidden">, {words.taskStates[item.state]}</span></span></li>
            ))}
          </ol>
        </details>
      )}
      {workspaceId !== null && <PortOffers of={running.map(({ handle, command }) => ({ workspaceId, conversationId: id, handle, command }))} />}
      {listed.length > 0 && (
        <details>
          <summary><strong>{running.length > 0 ? words.running(running.length) : strings.commands.ended(listed.length)}</strong><span className="one-line mono">{listed[0]?.command}</span></summary>
          <CommandRows id={id} commands={listed} onOutput={setShown} />
        </details>
      )}
      {output && <OutputDialog key={output.handle} conversationId={id} command={output} onClose={() => setShown(null)} />}
    </div>
  );
}

/** Commands that the assistant started in the background, each with its output and a way to stop it. */
export function CommandRows({ id, commands, onOutput }: { id: string; commands: BackgroundCommand[]; onOutput: (handle: string) => void }) {
  const workspaceId = useStore(conversations, ({ byId }) => byId[id]?.workspaceId ?? null);
  const workspace = useWorkspace(workspaceId);
  return (
    <ul className="commands">
      {commands.map((each) => (
        <li key={each.handle}>
          <code className="full-address">{each.command}</code>
          <span className="command-actions">
            {!each.running && each.exitCode !== null && <Badge tone={each.exitCode === 0 ? "plain" : "warn"}>{strings.commands.exit(each.exitCode)}</Badge>}
            <Button small needsServer aria-label={strings.commands.outputOf(each.command)} onClick={() => onOutput(each.handle)}>{strings.commands.output}</Button>
            {each.running && workspaceId !== null && <PortButton place={{ workspaceId, conversationId: id, handle: each.handle }} label={strings.previews.portOf(each.command)} blocked={workspace && programBlock(workspace)} />}
            {each.running && <ActionButton small icon="stop" aria-label={words.stopCommand(each.command)} action={() => attempt(() => call("conversations.stopBackground", { id, handle: each.handle }))}>{strings.chat.stop}</ActionButton>}
          </span>
        </li>
      ))}
    </ul>
  );
}
