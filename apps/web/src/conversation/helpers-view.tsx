import type { ToolCall } from "@newharness/protocol";
import { Markdown } from "../markdown/markdown.tsx";
import { openConversation } from "../state/open-conversation.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Badge } from "../ui/parts.tsx";
import type { HandedOn, HelperReport } from "./describe-call.ts";

const words = strings.tools;
const tones: Record<string, "plain" | "accent" | "ok" | "warn" | "danger"> = { running: "accent", asking: "warn", done: "ok", failed: "danger", stopped: "warn" };

/** How far the helpers of this call are, while they are at work. */
export const useHelperStates = (call: ToolCall): Record<string, string> | null => {
  const progress = useStore(openConversation, (state) => (state.current?.helpers?.callId === call.id ? state.current.helpers : null));
  return progress && Object.fromEntries(progress.tasks.map(({ id, state }) => [id, state]));
};

/** How far each task is and what it was asked, and its report once there is one. */
export function HelpersView({ tasks, states, reports }: { tasks: HandedOn[]; states: Record<string, string>; reports: HelperReport[] }) {
  return (
    <ul className="helpers">
      {tasks.map(({ id, helper, task, needs, files, check }, index) => {
        const report = reports.find((entry) => entry.id === id);
        const about = [needs.length > 0 && words.taskNeeds(needs.join(", ")), files.length > 0 && words.taskFiles(files.join(", "))].filter(Boolean).join(". ");
        const state = report?.state ?? states[id] ?? "waiting";
        return (
          <li key={index}>
            <p className="helper-line">
              <strong>{id}</strong><span className="help">{words.helpers[helper] ?? helper}</span>
              <Badge tone={tones[state] ?? "plain"}>{words.helperStates[state] ?? state}</Badge>
              {report ? report.turns > 0 && <span className="help">{words.steps(report.turns)}</span> : about && <span className="help">{about}</span>}
            </p>
            {report && about && <p className="help">{about}</p>}
            {report && <Markdown text={report.text} />}
            {report?.cut && <p className="help">{words.reportCut}</p>}
            <details><summary>{words.taskAsked}</summary><p className="pre-line">{task}</p>{check && <p className="pre-line">{words.taskCheck(check)}</p>}</details>
          </li>
        );
      })}
    </ul>
  );
}
