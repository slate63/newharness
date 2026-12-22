/** The word being typed at the caret when it begins with `@`, with where it stands, or null. */
export function mentionAt(text: string, caret: number): { query: string; start: number; end: number } | null {
  const match = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret));
  if (!match) return null;
  const query = match[1] ?? "";
  return { query: query.toLowerCase(), start: caret - query.length - 1, end: caret };
}

/** The text without that word, and without the double space it would leave behind. */
export function withoutMention(text: string, { start, end }: { start: number; end: number }): string {
  const after = text.slice(end);
  return text.slice(0, start) + (start === 0 || /\s$/.test(text.slice(0, start)) ? after.replace(/^ /, "") : after);
}

/** The text with that word replaced, followed by one space. */
export function replaceMention(text: string, { start, end }: { start: number; end: number }, by: string): string {
  return `${text.slice(0, start)}${by} ${text.slice(end).replace(/^ /, "")}`;
}

/** Best matches first: names that begin with the query, then names that contain it, then descriptions. */
export function rankByName<T extends { name: string; description: string }>(list: T[], query: string): T[] {
  const rank = ({ name, description }: T): number => {
    const lower = name.toLowerCase();
    if (lower.startsWith(query)) return 0;
    if (lower.includes(query)) return 1;
    return description.toLowerCase().includes(query) ? 2 : 3;
  };
  return list.map((entry) => ({ entry, at: rank(entry) })).filter(({ at }) => at < 3).sort((a, b) => a.at - b.at || a.entry.name.localeCompare(b.entry.name)).map(({ entry }) => entry);
}
