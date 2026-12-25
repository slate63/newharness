import { nearestNames } from "@newharness/runtime";
import { helperNames, kindOf, type OwnCopy } from "./kinds.ts";
import { filesProblem, overlap } from "./scope.ts";

export const mostTasks = 12;
/** `own` is there when `helper` is not one of the five. */
export type HelperTask = { id: string; helper: string; own?: OwnCopy; task: string; needs: string[]; files: string[] | null; check: string };
type Given = { task?: string | undefined; tasks?: { id: string; helper: string; task: string; needs?: string[] | undefined; files?: string[] | undefined; check?: string | undefined }[] | undefined };

const chatExample = '{"tasks": [{"id": "costs", "helper": "scout", "task": "..."}, {"id": "check-costs", "helper": "reviewer", "task": "...", "needs": ["costs"]}]}';
const example = '{"tasks": [{"id": "find-forms", "helper": "scout", "task": "..."}, {"id": "fix-forms", "helper": "builder", "task": "...", "needs": ["find-forms"], "files": ["src/forms/**"]}]}';

/** What is said of a name that no helper has. `names` are those of the helpers beside the five. */
export const noHelper = (name: string, names: readonly string[], kinds: readonly string[] = helperNames): string =>
  `There is no helper named "${name.slice(0, 60)}". Did you mean: ${nearestNames(name, [...names, ...kinds]).join(", ")}?`;

/** Reads what the model asked for. `find` knows the helpers that are not one of the five, and `names` lists them. `kinds` are those of the five that can be started here. What is wrong with it is said so that a small model can put it right in one go. */
export function readPlan(given: Given, find: (name: string) => OwnCopy | undefined = () => undefined, names: () => readonly string[] = () => [], kinds: readonly string[] = helperNames): { tasks: HelperTask[]; problem?: undefined } | { problem: string; tasks?: undefined } {
  const wrong = (problems: string[]) => ({ problem: `Nothing was started. ${problems.slice(0, 6).join(" ")} Correct the list and call delegate again.` });
  if (!given.tasks?.length) {
    // One task without a list: the form from before there were lists.
    if (given.task?.trim()) return { tasks: [{ id: "task", helper: kinds.includes("builder") ? "builder" : "scout", task: given.task, needs: [], files: null, check: "" }] };
    return wrong([`Give a list of tasks, like ${kinds.includes("builder") ? example : chatExample}.`]);
  }
  if (given.tasks.length > mostTasks) return wrong([`There are ${given.tasks.length} tasks, and one call takes at most ${mostTasks}. Join small tasks, or hand on the first ${mostTasks} now and the rest once they are done.`]);
  const problems: string[] = [];
  const ids = new Set(given.tasks.map((task) => task.id));
  const known = [...ids].join(", ");
  const seen = new Set<string>();
  const tasks = given.tasks.map((task): HelperTask => {
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(task.id)) problems.push(`"${task.id.slice(0, 60)}" cannot be an id: use up to 40 lowercase letters, digits and dashes, such as fix-forms.`);
    if (seen.has(task.id)) problems.push(`The id "${task.id}" is used more than once: give every task its own.`);
    seen.add(task.id);
    if (!task.task.trim()) problems.push(`Task "${task.id}" has no text: say everything the helper must know.`);
    const needs = [...new Set(task.needs ?? [])];
    for (const need of needs) {
      if (need === task.id) problems.push(`Task "${task.id}" needs itself: remove that from its needs.`);
      else if (!ids.has(need)) problems.push(`Task "${task.id}" needs "${need}", which is not in the list. The ids are: ${known}.`);
    }
    // An empty list is how small models leave it out.
    const files = task.files?.length ? task.files : null;
    const badFiles = files && filesProblem(files);
    if (badFiles) problems.push(`Task "${task.id}": ${badFiles}`);
    const isKind = kinds.includes(task.helper);
    const own = isKind ? undefined : find(task.helper);
    if (!isKind && !own) problems.push(noHelper(task.helper, names(), kinds));
    return { id: task.id, helper: task.helper, ...(own ? { own } : {}), task: task.task, needs, files, check: task.check?.trim() ?? "" };
  });
  if (problems.length) return wrong(problems);
  const circle = findCircle(tasks);
  if (circle) return wrong([`These tasks wait for each other in a circle, so none could start: ${circle.map((id, index) => `${id} needs ${circle[(index + 1) % circle.length]}`).join(", ")}. Remove one of these needs.`]);
  return { tasks };
}

function findCircle(tasks: readonly HelperTask[]): string[] | undefined {
  const needs = new Map(tasks.map((task) => [task.id, task.needs]));
  const cleared = new Set<string>();
  const follow = (id: string, way: string[]): string[] | undefined => {
    if (way.includes(id)) return way.slice(way.indexOf(id));
    if (cleared.has(id)) return undefined;
    for (const need of needs.get(id) ?? []) { const circle = follow(need, [...way, id]); if (circle) return circle; }
    cleared.add(id);
    return undefined;
  };
  for (const { id } of tasks) { const circle = follow(id, []); if (circle) return circle; }
  return undefined;
}

/** Whether the helper of a task may change files. */
export const writes = ({ helper, own }: Pick<HelperTask, "helper" | "own">): boolean => kindOf({ kind: helper, ...(own ? { own } : {}) })?.writes ?? false;
/** Two helpers that must not work together: they could change the same file, or one joins pieces that must lie still. One that names no files may change any. */
export const clash = (a: HelperTask, b: HelperTask): boolean =>
  writes(a) && writes(b) && (a.helper === "joiner" || b.helper === "joiner" || overlap(a.files, b.files));
