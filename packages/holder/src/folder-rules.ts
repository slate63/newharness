import { readdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";
import { refusalFor } from "@newharness/core/workspace/files";
import type { FolderMode, HeldFolder, HolderCall } from "@newharness/protocol/holder";
import { isSecret, nameRefusal, seen, spellingRefusal } from "./names.ts";

/** A folder of this computer that its owner offers. `host` is its real path, as `realpathSync.native` gives it, and is never sent. */
export type OwnFolder = { held: HeldFolder; host: string };

/** From the strictest to the one that asks least. */
const modes: readonly FolderMode[] = ["plan", "ask", "accept-edits", "auto-run"];
export const stricter = (a: FolderMode, b: FolderMode): FolderMode => (modes.indexOf(a) <= modes.indexOf(b) ? a : b);
/** Windows gives no way to be sure that a change stays inside a folder, so there everything is only looked at. */
export const onlyLooks = (system: NodeJS.Platform) => system !== "darwin" && system !== "linux";
/** What the server is told of a folder. */
export const told = (held: HeldFolder, system: NodeJS.Platform = process.platform): HeldFolder =>
  ({ ...held, mode: onlyLooks(system) ? "plan" : held.mode, undo: held.undo && !onlyLooks(system), instructionFiles: held.trusted ? held.instructionFiles : [] });

/** The path of a call from the linked folder on: "" is the folder itself. */
export const inner = (path: string): string => path.slice("/workspace/".length);
/** A sentence that begins with such a path, with the path as the model knows it. */
export const inFull = (message: string, path: string): string => (path && [path, seen(path)].some((name) => message.startsWith(`${name} `)) ? `/workspace/${message}` : message);
export type Why = "mode" | "secret" | "delete" | "command";
export type Judgement = { verdict: "allow" } | { verdict: "ask"; why: Why } | { verdict: "refuse"; message: string };

const allow: Judgement = { verdict: "allow" };
const refuse = (message: string): Judgement => ({ verdict: "refuse", message });
/** The computer's own answer to a call, whatever the server thinks of it. */
export function judge(call: HolderCall, folder: HeldFolder, conversationMode: FolderMode, system: NodeJS.Platform = process.platform): Judgement {
  if (folder.paused) return refuse("This folder is paused on the computer.");
  const paths = ["path" in call ? call.path : undefined, "to" in call ? call.to : undefined].filter((path) => path !== undefined);
  for (const path of paths) {
    if (path !== "/workspace" && !path.startsWith("/workspace/")) return refuse(`${seen(path)} is outside the linked folder.`);
    // Looks only at the form of the path: nothing is protected from this caller.
    const refusal = refusalFor(inner(path), "unpack") ?? spellingRefusal(inner(path), system);
    if (refusal) return refuse(inFull(refusal, inner(path)));
  }
  const secret = paths.some((path) => isSecret(inner(path)));
  const mode = stricter(folder.mode, conversationMode);
  const change = (): Judgement => {
    if (onlyLooks(system)) return refuse("Files in a linked folder can only be read on this system, not changed.");
    if (mode === "plan") return refuse("Nothing is changed in this folder while it is only looked at.");
    if (secret) return { verdict: "ask", why: "secret" };
    return mode === "ask" ? { verdict: "ask", why: "mode" } : allow;
  };
  switch (call.do) {
    case "exists": case "list": case "hash": case "turn": case "changes": case "stop": case "background": return allow;
    // Until commands run in linked folders, nobody gets at a port of this computer or a terminal on it, in no mode.
    case "port.open": case "terminal.open": return refuse("There are no terminals and no previews of programs in a linked folder.");
    case "readText": case "readBytes": case "search": return secret ? { verdict: "ask", why: "secret" } : allow;
    case "writeText": case "makeFolder": case "move": case "remove": {
      for (const path of paths) {
        const refusal = nameRefusal(inner(path), system);
        if (refusal) return refuse(inFull(refusal, inner(path)));
      }
      const judged = change();
      return call.do === "remove" && judged.verdict !== "refuse" ? { verdict: "ask", why: "delete" } : judged;
    }
    case "revert": {
      const refusal = refusalFor(inner(call.path), "undo");
      return refusal ? refuse(inFull(refusal, inner(call.path))) : change();
    }
    case "rewind": return change();
    case "run": case "start":
      if (folder.commands.engine === "none") return refuse("No command runs in this folder.");
      if (mode === "plan") return refuse("No command runs in this folder while it is only looked at.");
      return mode === "auto-run" ? allow : { verdict: "ask", why: "command" };
    default: return refuse("This kind of call is not for a linked folder.");
  }
}
export const verdict = (call: HolderCall, folder: HeldFolder, conversationMode: FolderMode, system?: NodeJS.Platform): Judgement["verdict"] => judge(call, folder, conversationMode, system).verdict;

const words = {
  closed: "This folder cannot be linked, because it holds more than one piece of work or things that must stay private.",
  gone: "The folder is not there any more. Choose it again in Folders.",
  disk: "This folder cannot be linked, because it lies on a disk where nobody can make sure that the assistant stays inside the folder.",
};
/** Each with all that is below it. */
const systemFolders: Partial<Record<NodeJS.Platform, readonly string[]>> = {
  darwin: ["/System", "/Library", "/Applications", "/usr", "/bin", "/sbin", "/etc", "/var", "/private", "/opt"],
  linux: ["/etc", "/usr", "/bin", "/sbin", "/lib", "/var", "/root", "/boot", "/proc", "/sys", "/dev", "/run"],
};
const windowsFolders = ["Windows", "Program Files", "Program Files (x86)", "ProgramData"];
/** Below a home folder. */
const privateFolders: Partial<Record<NodeJS.Platform, string>> = { darwin: "Library", win32: "AppData" };

const real = (path: string): string | undefined => { try { return realpathSync.native(path); } catch { return undefined; } };
/** The number of a folder on this computer, whatever leads to it. */
function numberOf(path: string): string | undefined {
  try { const { dev, ino } = statSync(path, { bigint: true }); return ino ? `${dev}:${ino}` : undefined; } catch { return undefined; }
}

/**
 * Whether a folder may be linked. `linked` are those that are, and `own` the app's folders. The paths are compared as text; for the system this
 * runs on, also by where they really lead and by the numbers of the folders, so that no other spelling, link or second mount gets round the rule.
 * `host` is the path to keep: the real one, which was judged.
 */
export function mayLink(path: string, linked: readonly string[], system: NodeJS.Platform, { home = homedir(), own = [] }: { home?: string; own?: readonly string[] } = {}): { ok: true; host: string } | { ok: false; reason: string } {
  const here = system === process.platform;
  const way = system === "win32" ? win32 : posix;
  const no = (reason: string) => ({ ok: false as const, reason });
  if (!way.isAbsolute(path)) return no(words.gone);
  const whole = (each: string) => way.resolve((here ? real(each) : undefined) ?? each);
  if (here && real(path) === undefined) return no(words.gone);
  const folder = whole(path);
  // Another computer, or a device by its own name: neither tells reliably when a folder there changes.
  if (system === "win32" && folder.startsWith("\\\\")) return no(words.disk);

  const above = (each: string): string[] => { const up = way.dirname(each); return up === each ? [each] : [each, ...above(up)]; };
  const spelled = (each: string) => (system === "linux" ? each : each.normalize("NFC").toLowerCase());
  const known = (each: string): string[] => { const number = here ? numberOf(each) : undefined; return number === undefined ? [spelled(each)] : [spelled(each), number]; };
  const namesOf = (each: string) => new Set(above(each).flatMap(known));
  const has = (names: ReadonlySet<string>, each: string) => known(each).some((name) => names.has(name));
  const mine = namesOf(folder);
  const isIn = (each: string) => has(mine, each);
  const holds = (each: string) => has(namesOf(each), folder);

  const top = way.parse(folder).root;
  const homes = [way.dirname(whole(home)), system === "win32" ? way.join(top, "Users") : system === "darwin" ? "/Users" : "/home"];
  // The home folder of anybody, of whom only the usual place is known, and one's own wherever it is.
  const usual = above(folder).filter((each) => spelled(way.dirname(each)) === spelled(homes[1] as string) && each !== top);
  if (folder === top || holds(whole(home)) || homes.some(holds) || usual.includes(folder)) return no(words.closed);
  for (const each of [whole(home), ...usual]) {
    if (above(folder).some((step) => spelled(way.dirname(step)) === spelled(each) && way.basename(step).startsWith("."))) return no(words.closed);
    const closed = privateFolders[system];
    if (closed && isIn(way.join(each, closed))) return no(words.closed);
  }
  const closed = system === "win32" ? [...windowsFolders.map((name) => way.join(top, name)), ...(here ? ["SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData", "APPDATA", "LOCALAPPDATA"].flatMap((name) => process.env[name] ?? []) : [])] : systemFolders[system] ?? [];
  if (closed.some((each) => isIn(each) || isIn(whole(each)))) return no(words.closed);
  if (system === "darwin" && [folder, way.dirname(folder)].some((each) => spelled(each) === "/volumes")) return no(words.closed);
  if ([...linked, ...own].map(whole).some((each) => isIn(each) || holds(each))) return no(words.closed);
  if (!here) return { ok: true, host: folder };

  let stat;
  try { stat = statSync(folder, { bigint: true }); if (!stat.isDirectory()) return no(words.gone); } catch { return no(words.gone); }
  if (stat.dev !== statSync(way.dirname(folder), { bigint: true }).dev) return no(words.closed);
  // What has a dot in front of its name in the home folder can be a link to where it really lies, or be mounted a second time.
  const aroundHome = namesOf(whole(home));
  let hidden: string[];
  try { hidden = readdirSync(home).filter((name) => name.startsWith(".")).map((name) => join(home, name)); } catch { hidden = []; }
  if (hidden.some((each) => { const place = real(each); return place !== undefined && !has(aroundHome, place) && (isIn(place) || holds(place)); })) return no(words.closed);
  // Without this an opened folder could not be reached again but by its name.
  if (system === "darwin" && numberOf(`/.vol/${stat.dev}/${stat.ino}`) !== `${stat.dev}:${stat.ino}`) return no(words.disk);
  return { ok: true, host: folder };
}
