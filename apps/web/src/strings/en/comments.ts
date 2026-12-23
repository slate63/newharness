const lines = (from: number, to: number): string => (from === to ? `line ${from}` : `lines ${from} to ${to}`);
const count = (number: number): string => (number === 1 ? "1 comment" : `${number} comments`);
const they = (number: number): string => (number === 1 ? "The comment that went with this message is" : `The ${number} comments that went with this message are`);

export const comments = {
  count, bar: "Comments for the assistant", show: "Show", discard: "Discard", send: "Send", sendNamed: (number: number) => `Send ${count(number)}`,
  discardTitle: (number: number) => `Discard ${count(number)}?`, discardText: "What you wrote is deleted, on your other devices too.",
  title: "Comment for the assistant", text: "Comment", quote: "The lines", add: "Add comment", save: "Save comment", saving: "Saving", missing: "Write a comment first.", tooLong: (characters: string) => `A comment can have 2,000 characters. This one has ${characters}.`,
  shortened: (from: number, to: number) => `You chose more lines than fit into one comment. This one is about ${lines(from, to)}.`, lineTooLong: "This line is too long to comment on. Write about it in a message.",
  added: (number: number) => `Comment added. ${number === 1 ? "It waits" : `${number} comments wait`} above the message box.`, deleted: "This conversation was deleted.",
  line: (number: number) => `Comment on line ${number}`, removedLine: (number: number) => `Comment on removed line ${number}`, help: "To comment on lines, choose a line number, or drag over several.", helpKeys: "With the keyboard, hold Shift and use the arrow keys.",
  part: "Comment on this part", partAt: (from: number, to: number) => `Comment on this part, ${lines(from, to)}`, onLines: "Comment", onLinesHint: "Comment on the lines you selected", selectFirst: "Select the lines first, or choose a line number.", saveFirst: "Save the file first.",
  place: (path: string, removed: boolean, from: number, to: number) => `${path}, ${removed ? "removed " : ""}${lines(from, to)}`, plan: "The plan",
  edit: "Edit", remove: "Delete", removeTitle: "Delete this comment?", removeText: "It is not sent to the assistant.", of: (action: string, place: string) => `${action}: ${place}`,
  notSentAgain: (number: number) => `${they(number)} not sent again. Write here what still counts.`, notBack: (number: number) => `${they(number)} not brought back.`,
} as const;
