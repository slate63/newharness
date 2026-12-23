export const research = {
  title: "Research", attachOr: "Attach files or start research",
  leaves: (service: string) => `Search words made from your question go to ${service}.`, takes: (minutes: number) => `The report takes up to ${minutes} minutes, longer when others use the model.`,
  question: "Question", needsQuestion: "Write the question first.", tooLong: "The question can have at most 4,000 characters.",
  size: "How thorough", sizes: { short: "Short", standard: "Standard", thorough: "Thorough" }, limits: (searches: number, pages: number, minutes: number) => `Up to ${searches} searches, ${pages} pages and ${minutes} minutes`,
  projectFiles: "Use the project's files", projectFilesHelp: "They are used only after the last search.", filesWait: "Research does not read the attached files. They stay in the message box for your next message.", withoutPlan: "Start without showing me the plan", start: "Start",
  one: (title: string) => `Research: ${title}`,
  steps: {
    plan: "Making the plan", search: "Searching the web", read: "Reading pages", gaps: "Looking for what is missing", outline: "Ordering what was found", write: "Writing the report", check: "Checking the statements", summary: "Writing the short answer",
  },
  states: { asking: "The plan is ready. Change what you like, then start.", queued: (position: number) => `Waiting for its turn, place ${position}`, waiting: "Waiting for its turn", starting: "Starting", paused: "Paused", finished: "The report is ready", failed: "There is no report" },
  counts: {
    pages: (read: number, most: number) => `${read} of ${most} pages`, facts: (count: number) => (count === 1 ? "1 fact" : `${count} facts`), searches: (made: number, most: number) => `${made} of ${most} searches`,
    sections: (done: number, all: number) => `${done} of ${all} sections`,
  },
  pages: "Pages", noPages: "No pages yet.",
  pause: "Pause", resume: "Continue", again: "Try again", finishNow: "Finish now", finishing: "The report is being written from what there is.", cancel: "Cancel", open: "Open the report", hide: "Hide this",
  cancelTitle: "Cancel this research?", cancelText: "What was found is lost and there will be no report. To get a report from what there is, press \"Finish now\" instead.", keepGoing: "Keep going", cancelAction: "Cancel the research",
  plan: {
    title: "Title", answer: "Leave it empty if it does not matter.", parts: "Parts to look into", part: (number: number) => `Part ${number}`, queries: "Search words", queriesHelp: "One search on each line, at most three.",
    add: "Add a part", remove: (number: number) => `Remove part ${number}`, full: "A plan can have at most 8 parts.", last: "A plan needs at least one part.",
    problems: { text: "Say what to look into.", queries: "Write one to three searches, each on its own line.", long: "A search can have at most 300 characters." },
  },
  told: { started: "You started research on the web", finished: "The research report is ready", failed: "The research ended without a report", cancelled: "You cancelled the research" },
} as const;
