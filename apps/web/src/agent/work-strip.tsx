import type { BackgroundCommand, TodoItem } from "@newharness/protocol";
import { attempt, call } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { Icon } from "../ui/icons.tsx";
import { ActionButton } from "../ui/parts.tsx";

const words = strings.agent;

/** The task list and the commands still running, folded to one line above the message box. */
export function WorkStrip({ id, todo, background }: { id: string; todo: TodoItem[]; background: BackgroundCommand[] }) {
  const running = background.filter((each) => each.running);
  if (todo.length === 0 && running.length === 0) return null;
  const done = todo.filter((item) => item.state === "done").length;
  const doing = todo.find((item) => item.state === "doing");
  return (
    <div className="work-strip">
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
      {running.length > 0 && (
        <details>
          <summary><strong>{words.running(running.length)}</strong><span className="one-line mono">{running[0]?.command}</span></summary>
          <ul className="commands">
            {running.map((each) => (
              <li key={each.handle}><code className="full-address">{each.command}</code><ActionButton small icon="stop" aria-label={words.stopCommand(each.command)} action={() => attempt(() => call("conversations.stopBackground", { id, handle: each.handle }))}>{strings.chat.stop}</ActionButton></li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
