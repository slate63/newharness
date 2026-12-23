/** The passage of a text that looks most like the one that was not found. */
export function nearestPassage(text: string, wanted: string): string {
  const lines = text.split("\n");
  const target = wanted.split("\n").map((line) => line.trim()).filter(Boolean);
  const size = Math.max(1, wanted.split("\n").length);
  let best = { score: 0, at: 0 };
  const words = new Set(target.flatMap((line) => line.match(/\w+/g) ?? []));
  for (let at = 0; at < lines.length; at++) {
    const window = lines.slice(at, at + size);
    const score = window.reduce((sum, line) => sum + (target.includes(line.trim()) && line.trim() ? 3 : 0) + (line.match(/\w+/g) ?? []).filter((word) => words.has(word)).length / 10, 0);
    if (score > best.score) best = { score, at };
  }
  const start = Math.max(0, best.at - 2);
  return lines.slice(start, best.at + size + 2).map((line, index) => `${start + index + 1}\t${line}`).join("\n").slice(0, 3000);
}

type Options = {
  /** What the text is called in an answer. */
  name: string;
  /** Replaces the passage wherever it stands. */
  all?: boolean | undefined;
  /** How the nearest passage is shown. */
  show?: (passage: string) => string;
};
/** `matches`: how often the passage was found, when that is what was wrong. */
export type Replaced = { after: string } | { problem: string; summary: string; matches?: number };

/** Puts new text in the place of the one passage that is exactly the old one. It never matches loosely. */
export function replaceOnce(text: string, oldText: string, newText: string, { name, all = false, show = (passage) => passage }: Options): Replaced {
  // Texts with Windows line ends are matched and changed as they are.
  const windows = text.includes("\r\n");
  const adapt = (value: string) => (windows ? value.replace(/\r?\n/g, "\r\n") : value);
  let wanted = adapt(oldText);
  let next = adapt(newText);
  const times = (passage: string) => (passage ? text.split(passage).length - 1 : 0);
  let matches = times(wanted);
  // The commonest slip is copying the line numbers that reading adds.
  if (matches === 0 && oldText.split("\n").every((line) => /^\s*\d+\t/.test(line) || line === "")) {
    const bare = (value: string) => value.split("\n").map((line) => line.replace(/^\s*\d+\t/, "")).join("\n");
    wanted = adapt(bare(oldText));
    next = adapt(bare(newText));
    matches = times(wanted);
  }
  if (matches === 0) return { problem: `old_text was not found in ${name}. The nearest passage is:\n${show(nearestPassage(text, oldText))}\nCopy the text exactly, without the line numbers.`, summary: `no match in ${name}`, matches };
  if (matches > 1 && !all) return { problem: `old_text appears ${matches} times in ${name}. Include more of the lines around it.`, summary: `${matches} matches in ${name}`, matches };
  if (wanted === next) return { problem: "old_text and new_text are the same, so there is nothing to change.", summary: "no change" };
  return { after: text.replaceAll(wanted, () => next) };
}
