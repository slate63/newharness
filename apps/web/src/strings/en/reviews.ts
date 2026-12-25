const pieces = (count: number): string => (count === 1 ? "1 piece" : `${count} pieces`);

export const reviews = {
  title: "Review", action: "Review", start: "Start the review", starting: "Reading the changes",
  of: { changes: "Review of the changes", branch: (base: string) => `Review against ${base}`, pull: "Review of a pull request", files: (count: number) => (count === 1 ? "Review of 1 file" : `Review of ${count} files`) },
  lead: "The model of this work is asked about each piece of the change by itself. What it finds is checked against the lines, but it can still be wrong, and it misses things.",
  depth: "How thorough", quick: "Quick", quickText: "One question for each piece", full: "Full", fullText: "Three questions for each piece. It takes about three times as long.",
  wish: "Look especially for", wishHelp: "You can leave this empty.", wishTooLong: "At most 500 characters.",
  tooMany: (lines: string) => `This change has ${lines} lines, and a review reads at most 3,000. Choose the files that matter.`, chosen: (lines: string) => `${lines} lines chosen`, noFiles: "Choose at least one file.",
  changedLines: (lines: string) => `${lines} lines`,
  states: { waiting: "Waits for another review", running: (at: number, total: number) => `Piece ${at} of ${total}`, done: "Done", stopped: "Stopped", failed: "Failed" }, stoppedAt: (done: number, total: number) => `Stopped after ${done} of ${total}`,
  stop: "Stop", goOn: "Go on", when: (when: string) => `Started ${when}`,
  seriousness: { high: "High", medium: "Medium", low: "Low" }, place: (path: string, line: number) => `${path}, line ${line}`,
  show: "Show", propose: "Propose a change", proposing: "Writing a change", proposeAgain: "Propose again", apply: "Apply", applying: "Applying", applyHint: "Writes this into the file. You can undo it in Files.", toAgent: "Send to the agent", allToAgent: (count: number) => `Send all ${count} to the agent`,
  dismiss: "Dismiss", takeBack: "Bring back", label: (action: string, place: string) => `${action}: ${place}`, proposal: "Proposed change",
  stale: "This file has changed since it was reviewed.", applied: "Applied", posted: "Posted",
  setAside: (count: number) => `Set aside (${count})`, setAsideHelp: "A second look did not agree with these, or there were more serious ones.", dismissed: (count: number) => `Dismissed (${count})`, done: (count: number) => `Done with (${count})`,
  notReviewed: (count: number) => `Not reviewed (${count})`, notReviewedHelp: "The model gave no usable answer about these, or they were too long.", leftOut: (count: number) => `Left out (${count})`,
  nothing: (read: number, total: number) => `Found nothing in ${read} of ${pieces(total)}. That is no proof.`, nothingYet: "Nothing found so far.",
  workGone: "The conversation of this review is gone.", noWorkspace: "Only work in a workspace can be reviewed.", nothingChanged: "Nothing has changed yet.", incognito: "A review is kept, so it cannot start from an incognito conversation.",
  command: "Review what this work changed", commandHint: "what to look especially for", earlier: "Reviews", missing: "This review is gone. Reviews are kept for 90 days.",
} as const;
