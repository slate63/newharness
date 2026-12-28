import { Brief } from "@newharness/protocol";
import { firstOf, readable } from "../online/characters.ts";
import { sha256 } from "../storage/ids.ts";

/** The heading of each part, in the order in which the model is asked for them. */
export const headings: Readonly<Record<keyof Brief, string>> = {
  happens: "What happens", should: "What should happen", show: "How to show it", files: "Files", statements: "Must hold afterwards", outOfScope: "Out of scope",
};
const parts = Object.keys(headings) as (keyof Brief)[];
const isList = (part: keyof Brief): boolean => part === "files" || part === "statements";

const longestReason = 2000;

/** The part that begins with this line. */
function partAt(line: string): keyof Brief | undefined {
  const text = line.trim();
  if (text.length > 100 || !/^(?:#|\*\*)/.test(text)) return undefined;
  const name = text.replace(/[#*:]/g, "").trim().toLowerCase();
  return parts.find((part) => headings[part].toLowerCase() === name);
}
/** What stands behind each `- `. A line without one goes on with the item before it. */
function itemsOf(lines: readonly string[]): string[] {
  const items: string[] = [];
  let isOpen = false;
  for (const line of lines) {
    const item = /^\s*(?:[-*+]|\d{1,3}[.)])\s+(\S.*)$/.exec(line)?.[1]?.trim(), text = line.trim();
    if (item !== undefined) items.push(item);
    else if (text && isOpen) items.push(`${items.pop()} ${text}`);
    isOpen = item !== undefined || (isOpen && text !== "");
  }
  return items;
}
/** Models often put a path between backticks and say something about it behind them. */
const pathIn = (item: string): string => (/`([^`]+)`/.exec(item)?.[1] ?? item).trim().replace(/^(?:\/workspace\/|\.\/)/, "");

/** Why the model wrote no brief, when it says before any heading that this is no bug or too large. */
function refusalIn(lines: readonly string[]): string | undefined {
  for (const [index, line] of lines.entries()) {
    if (partAt(line)) return undefined;
    const text = line.replaceAll("**", "").replace(/^[\s#]+/, ""), said = /^(?:(not a bug)|too large)\s*(?::|$)/i.exec(text);
    if (!said) continue;
    const reason = [text.slice(said[0].length), ...lines.slice(index + 1)].join("\n").trim();
    return `${said[1] ? "Not a bug" : "Too large"}: ${firstOf(reason, longestReason) || "The model gave no reason."}`;
  }
  return undefined;
}

/** Reads what the model answered, which nobody has checked. `missing` names the parts that are not there or cannot be used, and `no` says why there is no brief. */
export function readBrief(answer: string): { brief: Brief } | { missing: string[] } | { no: string } {
  const lines = readable(answer).split("\n"), no = refusalIn(lines);
  if (no !== undefined) return { no };
  const found = new Map<keyof Brief, string[]>();
  let open: string[] | undefined;
  for (const line of lines) {
    const part = partAt(line);
    // Of a part that comes twice the last one counts.
    if (part) found.set(part, (open = []));
    else open?.push(line);
  }
  const given = Object.fromEntries(parts.map((part) => {
    const its = found.get(part) ?? [], items = isList(part) ? itemsOf(its) : [];
    return [part, part === "files" ? items.map(pathIn) : part === "statements" ? items : its.join("\n").trim()];
  }));
  const missing = parts.filter((part) => !given[part]?.length || !Brief.shape[part].safeParse(given[part]).success);
  return missing.length ? { missing: missing.map((part) => headings[part]) } : { brief: Brief.parse(given) };
}

/** Of every word in it, whatever the order of its fields. */
export const hashBrief = (brief: Brief): string => sha256(JSON.stringify(parts.map((part) => brief[part])));
