export const tools = {
  running: "Running", waiting: "Waiting for you", ok: "Done", failed: "Failed", noResult: "No result was recorded.", summary: "Summary", steps: (count: number) => (count === 1 ? "1 step" : `${count} steps`), request: "Request", result: "Result", output: "Output so far", printed: "Output", command: "Command", exit: (code: number) => `Exit code ${code}`, timedOut: "Timed out", notAllowed: "Not allowed", background: "In the background",
  backgroundHelp: (handle: string, path: string) => `Runs as ${handle}. Its output goes to ${path}.`, findKinds: { skills: "in skills", tools: "in MCP tools", knowledge: "in project files", memory: "in memories", conversations: "in earlier chats" } as Record<string, string>,
  handed: (count: number) => (count === 1 ? "1 task" : `${count} tasks`), taskAsked: "What it was asked", taskCheck: (check: string) => `Done when: ${check}`, reportCut: "This report is too long to show in full. Only the beginning is here.",
  helpersNow: { done: (done: number, count: number) => `${done} of ${count} done`, atWork: (count: number) => `${count} at work`, asking: (count: number) => (count === 1 ? "1 needs you" : `${count} need you`), notDone: (count: number) => `${count} not done` },
  helpersOver: (summary: string) => `The helpers are finished. ${summary}.`, helperList: "Tasks", helperLabel: (id: string, kind: string) => `${id} (${kind})`, stopHelper: (id: string) => `Stop ${id}`, stopLone: "Stop this helper",
  waitsFor: (ids: string) => `Waits for ${ids}`, waitsTurn: "Waits for its turn", asksAbove: "Its request is above the message box", sideBySide: (ids: string) => `At the same time as ${ids}`, workedBeside: (ids: string) => `It worked at the same time as ${ids}.`, others: (count: number) => (count === 1 ? "1 other" : `${count} others`),
  taskFiles: (files: string) => `May change ${files}`, taskAnyFile: "May change any file in the workspace", taskNoFile: "Changes no files", taskAbout: (files: string) => `About ${files}. Changes no files`, taskNeeds: (ids: string) => `Needs the report of ${ids}`,
  helperSteps: "What it did", noSteps: "No steps yet.", notStarted: "It has not started yet.", earlierSteps: (count: number) => (count === 1 ? "1 earlier step is not shown." : `${count} earlier steps are not shown.`), helperText: "Latest text", textCut: "Only the end is shown.", helperReport: "Report", openingHelper: "Opening",
  doing: {
    queued: "Waiting for the model to be free", thinking: "Thinking", writing: "Writing", next: (name: string) => `Next: ${name}`, other: (name: string, about: string) => (about ? `${name}: ${about}` : name),
    tools: { read: (about: string) => `Reading ${about}`, run: (about: string) => `Running ${about}`, search: (about: string) => `Searching for ${about}`, find: (about: string) => `Looking up ${about}`, edit: (about: string) => `Editing ${about}`, write: (about: string) => `Writing ${about}`, activate_skill: (about: string) => `Loading the skill ${about}`, call_tool: (about: string) => `Using ${about}` } as Record<string, (about: string) => string>,
  },
  helperStates: { interrupted: "Cut short", waiting: "Not started yet", running: "Working", asking: "Waiting for you", done: "Done", failed: "Failed", skipped: "Skipped", stopped: "Stopped" } as Record<string, string>,
  spilled: "The full output was too long to include. The model can read the rest from a file.",
  names: {
    read: "Read file", run: "Run command", panel: "Side panel", find: "Look up", activate_skill: "Load skill", call_tool: "Use an MCP tool", ask_user: "Question for you",
    note: "Propose a memory", search: "Search files", edit: "Edit file", write: "Write file", todo: "Task list", delegate: "Hand off work",
  } as Record<string, string>,
  went: { deleted: "Deleted", moved: "Moved", fromTo: (from: string, to: string) => `${from} to ${to}` },
  helpers: { scout: "Scout", builder: "Builder", checker: "Checker", reviewer: "Reviewer", joiner: "Joiner" } as Record<string, string>,
} as const;
