import type { ConversationEvent } from "@newharness/protocol";
import { asSource } from "../../conversation/source.ts";
import type { EventOf } from "../../conversation/store.ts";
import type { Workspace } from "../workspace.ts";
import type { BackgroundState } from "./engine.ts";

const mostLines = 20;
const mostCharacters = 1500;

/** Names the command by when it began too, because after a restart the handles are given out again from the first. */
const labelOf = ({ handle, startedAt }: BackgroundState): string => `background:${handle}:${startedAt}`;
export const isBackgroundNews = (label: string): boolean => label.startsWith("background:");

/** The last characters of what a command printed. `more`: it printed others before them. */
export async function lastPrinted(workspace: Pick<Workspace, "readEnd">, { outputPath }: BackgroundState, most: number): Promise<{ text: string; more: boolean }> {
  // No character of a string takes more than three bytes.
  const { bytes, more } = await workspace.readEnd(outputPath, most * 3);
  let start = 0;
  // The first letter may have been cut in two.
  while (more && start < 3 && ((bytes[start] ?? 0) & 0xc0) === 0x80) start++;
  const text = bytes.toString("utf8", start);
  return { text: endOf(text, most), more: more || text.length > most };
}
/** The end of a text, which does not begin with half a character. */
const endOf = (text: string, most: number): string => (text.length > most ? text.slice(-most).replace(/^[\udc00-\udfff]/, "") : text);

const count = (number: number, unit: string): string => `${number} ${unit}${number === 1 ? "" : "s"}`;
function lasted({ startedAt, endedAt }: BackgroundState): string {
  const seconds = Math.max(1, Math.round((Date.parse(endedAt ?? startedAt) - Date.parse(startedAt)) / 1000));
  if (seconds < 60) return count(seconds, "second");
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return count(minutes, "minute");
  return [count(Math.floor(minutes / 60), "hour"), ...(minutes % 60 ? [count(minutes % 60, "minute")] : [])].join(" and ");
}

async function newsText(workspace: Pick<Workspace, "readEnd">, command: BackgroundState): Promise<string> {
  const { handle, exitCode, stoppedBy } = command;
  if (stoppedBy === "person") return `The user stopped background command ${handle}.`;
  const ended = `Background command ${handle} ended ${exitCode === null ? "without an exit code" : `with exit code ${exitCode}`} after ${lasted(command)}.`;
  // Enough that empty lines at the end leave something to tell.
  const printed = await lastPrinted(workspace, command, mostCharacters * 10).catch(() => undefined);
  if (!printed) return `${ended} Its output could not be read.`;
  const last = endOf(printed.text.trimEnd().split("\n").slice(-mostLines).join("\n"), mostCharacters);
  return last.trim() ? `${ended} Last lines:\n${asSource(handle, last)}` : `${ended} It printed nothing.`;
}

/**
 * Tells the model of commands that ended since it was last told. What it was told stands in the history itself, so it is not told again after a
 * restart, and is told on another branch if that one has the start of the command. What it stopped itself it knows.
 */
export async function tellEnded(workspace: Pick<Workspace, "readEnd" | "background">, path: () => readonly ConversationEvent[], append: (notice: EventOf<"notice">["body"]) => unknown): Promise<void> {
  const ended = workspace.background().filter(({ running, stoppedBy }) => !running && stoppedBy !== "assistant");
  if (!ended.length) return;
  const events = path();
  const told = new Set(events.flatMap((event) => (event.kind === "notice" ? [event.body.label] : [])));
  const knows = ({ handle, startedAt }: BackgroundState) => events.some((event) => event.kind === "tool" && event.at >= startedAt && (event.body.detail as { handle?: string } | null | undefined)?.handle === handle);
  const news = ended.filter((command) => !told.has(labelOf(command)) && knows(command)).sort((a, b) => (a.endedAt ?? "").localeCompare(b.endedAt ?? ""));
  for (const command of news) append({ label: labelOf(command), text: await newsText(workspace, command) });
}
