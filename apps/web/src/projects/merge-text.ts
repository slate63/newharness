export type Edit = { base: string; text: string; outcome: "same" | "merged" | "conflict" };

/**
 * Brings a newer saved text into one that is being edited. Additions at the end, which is how proposals are kept,
 * join what the user wrote; any other change is left for the user to settle.
 */
export function followSaved(base: string, text: string, saved: string): Edit {
  if (saved === base) return { base, text, outcome: "same" };
  if (text === base || text === saved) return { base: saved, text: saved, outcome: "same" };
  const start = base.trimEnd();
  if (saved.startsWith(start)) return { base: saved, text: `${text.trimEnd()}\n${saved.slice(start.length).trimStart()}`, outcome: "merged" };
  return { base: saved, text, outcome: "conflict" };
}
