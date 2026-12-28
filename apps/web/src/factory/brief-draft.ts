import type { Brief } from "@newharness/protocol";

/** What stands in the fields while a brief is changed. `hash` is that of the brief it began with, and each line of `files` is a path. */
export type BriefDraft = Omit<Brief, "files"> & { files: string; hash: string };
export const fewestStatements = 2, mostStatements = 5;
const mostFiles = 100, longestPath = 1000;

export const draftOf = (brief: Brief, hash: string): BriefDraft => ({ ...brief, files: brief.files.join("\n"), hash });
export const linesOf = (text: string): string[] => text.split("\n").map((line) => line.trim()).filter(Boolean);
export const briefIn = ({ hash: _hash, files, statements, ...rest }: BriefDraft): Brief => ({ ...rest, files: linesOf(files), statements: statements.map((each) => each.trim()) });
/** What has to be put right before it can be saved. */
export const briefProblem = (draft: BriefDraft): "statements" | "files" | null => {
  const { files, statements } = briefIn(draft);
  return statements.some((each) => !each) ? "statements" : files.length > mostFiles || files.some((path) => path.length > longestPath) ? "files" : null;
};
