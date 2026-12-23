/** What the server puts into the frame's page for everything except a model's own HTML page, which comes here only to be printed. */
export type ViewerItem = { type: "markdown" | "code" | "svg" | "diagram" | "sheet" | "slides" | "html"; title: string; language: string; content: string; dark: boolean; mode: "show" | "point" | "print" | "present" };
const types: readonly unknown[] = ["markdown", "code", "svg", "diagram", "sheet", "slides"];
const modes: readonly unknown[] = ["show", "point", "print", "present"];

export function readItem(json: string): ViewerItem | null {
  let given: unknown;
  try {
    given = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof given !== "object" || given === null) return null;
  const { type, title, language, content, theme, mode } = given as Record<string, unknown>;
  if (!(types.includes(type) || (type === "html" && mode === "print")) || typeof content !== "string") return null;
  return { type: type as ViewerItem["type"], title: typeof title === "string" ? title : "", language: typeof language === "string" ? language : "", content, dark: theme === "dark", mode: modes.includes(mode) && (mode !== "present" || type === "slides") ? mode as ViewerItem["mode"] : "show" };
}

/** A final line break ends the last line; it does not begin an empty one. */
export const codeLines = (content: string): string[] => content.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");

/** Which slide a key leads to, counted from 0, or null for a key that leads nowhere. A pointer for talks sends the page keys. */
export function whereTo(key: string, at: number, count: number): number | null {
  const last = Math.max(count - 1, 0);
  switch (key) {
    case "ArrowRight": case " ": case "PageDown": return Math.min(at + 1, last);
    case "ArrowLeft": case "PageUp": return Math.max(at - 1, 0);
    case "Home": return 0;
    case "End": return last;
    default: return null;
  }
}
