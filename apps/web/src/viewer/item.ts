/** What the server puts into the frame's page for everything except a model's own HTML page. */
export type ViewerItem = { type: "markdown" | "code" | "svg" | "diagram"; title: string; language: string; content: string; dark: boolean };
const types: readonly unknown[] = ["markdown", "code", "svg", "diagram"];
/** Shown as their text until they have a drawing of their own. */
const drawnAs: Record<string, ViewerItem["type"]> = { sheet: "code", slides: "markdown" };

export function readItem(json: string): ViewerItem | null {
  let given: unknown;
  try {
    given = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof given !== "object" || given === null) return null;
  const { type: kind, title, language, content, theme } = given as Record<string, unknown>;
  const type = drawnAs[String(kind)] ?? kind;
  if (!types.includes(type) || typeof content !== "string") return null;
  return { type: type as ViewerItem["type"], title: typeof title === "string" ? title : "", language: typeof language === "string" ? language : "", content, dark: theme === "dark" };
}

/** A final line break ends the last line; it does not begin an empty one. */
export const codeLines = (content: string): string[] => content.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
