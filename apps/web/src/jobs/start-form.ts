import { type Connector, type GitHost, type ModelRef, type PermissionMode, serverNames, type Start, type StartDraft, type StartWhen } from "@newharness/protocol";
import { fromCron, planProblem, toCron, type Plan } from "./plan.ts";

export type WhenKind = StartWhen["kind"];
type When<Kind extends WhenKind> = Extract<StartWhen, { kind: Kind }>;
export type Watched = When<"git">["what"][number];
export const everyWatched: Watched[] = ["commits", "pull-requests", "issues", "releases", "failed-runs"];

/** What the dialog holds. Numbers are text while they are typed, and what belongs to another choice stays until the dialog is closed. */
export type StartForm = Pick<StartDraft, "name" | "enabled" | "prompt" | "ifStillGoing" | "withLast" | "tellMe" | "whenAsked" | "tools"> & {
  when: WhenKind; plan: Plan; timeZone: string; /** As the browser's field for a time writes it. */ at: string;
  check: When<"address">["check"]; perHour: string;
  /** Minutes between two looks. */ every: string; url: string;
  repository: string; what: Watched[]; branch: string;
  accountId: string; folder: string; from: string; subject: string;
  /** The workspace whose files are watched. */ watched: string; pattern: string; settle: string;
  does: "agent" | "chat" | "tell"; workspace: string; mode: PermissionMode; ownCopy: boolean; turns: string; minutes: string; hosts: boolean;
  projectId: string; web: boolean; model: ModelRef | null;
};

export const isTimed = (when: WhenKind): boolean => when === "repeat" || when === "once";
const usualEvery: Partial<Record<WhenKind, string>> = { feed: "60", git: "15", mail: "15" };
/** Text from outside may have asked for what needs a yes, so nobody is asked unless the person wants that. Nor does such work change files unasked. */
export function changeWhen(form: StartForm, when: WhenKind): StartForm {
  const next = { ...form, when, every: usualEvery[when] ?? form.every };
  if (isTimed(when) === isTimed(form.when)) return next;
  return settleMode({ ...next, whenAsked: isTimed(when) ? "wait" : "refuse" });
}
/** What comes from outside may change files unasked only in a copy. */
export const settleMode = (form: StartForm): StartForm => (isTimed(form.when) || form.ownCopy || form.mode === "plan" ? form : { ...form, mode: "ask" });

const two = (value: number): string => String(value).padStart(2, "0");
const toLocal = (iso: string): string => { const at = new Date(iso); return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}T${two(at.getHours())}:${two(at.getMinutes())}`; };

/** `workspace` is what is chosen until the person chooses something else. */
export function formOf(start: Start | null, workspace: string, timeZone: string): StartForm {
  const fresh: StartForm = {
    name: "", enabled: true, prompt: "", ifStillGoing: "skip", withLast: false, tellMe: "when-something", whenAsked: "wait", tools: [],
    when: "repeat", plan: { every: "weekday", time: "09:00" }, timeZone, at: "", check: "secret", perHour: "6", every: "60", url: "", repository: "", what: ["issues"], branch: "",
    accountId: "", folder: "INBOX", from: "", subject: "", watched: workspace, pattern: "", settle: "30",
    // As the server has them unless its administrator changed them, which it does not tell everyone.
    does: "chat", workspace, mode: "ask", ownCopy: false, turns: "200", minutes: "240", hosts: true, projectId: "", web: false, model: null,
  };
  if (!start) return fresh;
  const { name, enabled, prompt, ifStillGoing, withLast, tellMe, whenAsked, tools, model, does } = start;
  const form: StartForm = { ...fresh, ...whenFields(start.when), name, enabled, prompt, ifStillGoing, withLast, tellMe, whenAsked, tools, model };
  switch (does.kind) {
    case "agent": return { ...form, does: "agent", workspace: does.workspaceId, mode: does.mode, ownCopy: does.ownCopy, turns: String(does.limits.turns), minutes: String(does.limits.minutes), web: does.web, hosts: does.hosts };
    case "chat": return { ...form, does: "chat", projectId: does.projectId ?? "", web: does.web };
    // No server can save research yet.
    case "research": case "tell": return { ...form, does: "tell" };
  }
}
function whenFields(when: StartWhen): Partial<StartForm> {
  const { kind } = when;
  switch (kind) {
    case "repeat": return { when: kind, plan: fromCron(when.cron), timeZone: when.timeZone };
    case "once": return { when: kind, at: toLocal(when.at) };
    case "address": return { when: kind, check: when.check, perHour: String(when.perHour) };
    case "feed": return { when: kind, url: when.url, every: String(when.everyMinutes) };
    case "git": return { when: kind, repository: when.repository, what: when.what, branch: when.branch ?? "", every: String(when.everyMinutes) };
    case "mail": return { when: kind, accountId: when.accountId, folder: when.folder, from: when.from ?? "", subject: when.subject ?? "", every: String(when.everyMinutes) };
    case "files": return { when: kind, watched: when.workspaceId, pattern: when.pattern, settle: String(when.settleSeconds) };
  }
}

const hostIn = (address: string): string | null => {
  const url = URL.parse(address.trim());
  if (!url || !/^https?:$/.test(url.protocol)) return null;
  url.hostname = url.hostname.replace(/\.$/, "");
  return url.origin;
};
/** The saved git host whose account the server uses for this repository. Scheme, host and port all have to be the same. */
export const savedHostOf = (repository: string, hosts: readonly GitHost[]): GitHost | undefined => { const origin = hostIn(repository); return hosts.find(({ address }) => address === origin); };
/** What a host tells of. Of one that is not saved the server finds that out. */
export const watchable = (host: GitHost | undefined): Watched[] => (host?.kind === "forgejo" || host?.kind === "gitea" ? everyWatched.filter((each) => each !== "failed-runs") : everyWatched);
/** Whether what starts it is the person's own, so that the words of a search are shown before they leave. */
export const isPrivate = ({ when, repository }: Pick<StartForm, "when" | "repository">, hosts: readonly GitHost[]): boolean => when === "mail" || when === "files" || (when === "git" && savedHostOf(repository, hosts) !== undefined);
export const leastMinutes = ({ when, repository }: Pick<StartForm, "when" | "repository">, hosts: readonly GitHost[]): number => (when === "mail" || (when === "git" && savedHostOf(repository, hosts)) ? 5 : 15);

export const mostMinutes = 10_080;
export const within = (text: string, least: number, most: number): boolean => { const value = Number(text); return text.trim() !== "" && Number.isInteger(value) && value >= least && value <= most; };

const chosen = ({ what, repository }: StartForm, hosts: readonly GitHost[]): Watched[] => watchable(savedHostOf(repository, hosts)).filter((each) => what.includes(each));

export type StartProblem = "name" | "task" | "number" | "plan" | "time" | "past" | "feed" | "repository" | "what" | "account" | "folder" | "workspace";
/** The first thing that keeps it from being saved. The server has the last word. */
export function problemOf(form: StartForm, hosts: readonly GitHost[], now = Date.now()): StartProblem | null {
  if (!form.name.trim()) return "name";
  const problem = whenProblem(form, hosts, now);
  if (problem) return problem;
  if (form.does !== "tell" && !form.prompt.trim()) return "task";
  return form.does === "agent" && !(within(form.turns, 1, 1000) && within(form.minutes, 1, 10_000)) ? "number" : null;
}
function whenProblem(form: StartForm, hosts: readonly GitHost[], now: number): StartProblem | null {
  const often = (): StartProblem | null => (within(form.every, leastMinutes(form, hosts), mostMinutes) ? null : "number");
  switch (form.when) {
    case "repeat": return planProblem(form.plan) && "plan";
    case "once": { const at = Date.parse(form.at); return Number.isNaN(at) ? "time" : form.enabled && at <= now ? "past" : null; }
    case "address": return within(form.perHour, 1, 60) ? null : "number";
    case "feed": return hostIn(form.url) ? often() : "feed";
    case "git": return !hostIn(form.repository) || (URL.parse(form.repository.trim())?.pathname.split("/").filter(Boolean).length ?? 0) < 2 ? "repository" : chosen(form, hosts).length === 0 ? "what" : often();
    case "mail": return !form.accountId ? "account" : !form.folder.trim() ? "folder" : often();
    case "files": return !form.watched ? "workspace" : within(form.settle, 5, 3600) ? null : "number";
  }
}

function whenOf(form: StartForm, hosts: readonly GitHost[]): StartWhen {
  const { when: kind } = form, everyMinutes = Number(form.every);
  switch (kind) {
    case "repeat": return { kind, cron: toCron(form.plan), timeZone: form.timeZone };
    case "once": return { kind, at: new Date(form.at).toISOString() };
    case "address": return { kind, check: form.check, perHour: Number(form.perHour) };
    case "feed": return { kind, url: form.url.trim(), everyMinutes };
    case "git": return { kind, repository: form.repository.trim(), what: chosen(form, hosts), branch: form.branch.trim() || null, everyMinutes };
    case "mail": return { kind, accountId: form.accountId, folder: form.folder.trim(), from: form.from.trim() || null, subject: form.subject.trim() || null, everyMinutes };
    case "files": return { kind, workspaceId: form.watched, pattern: form.pattern.trim(), settleSeconds: Number(form.settle) };
  }
}
/** What is saved. `workspaceId` is where agent work happens, which may have been made just now. */
export function draftOf(form: StartForm, workspaceId: string, hosts: readonly GitHost[]): StartDraft {
  const { name, enabled, prompt, does, web, mode, ownCopy, hosts: reaches, turns, minutes, projectId, model, ifStillGoing, withLast, tellMe, whenAsked, tools } = form;
  const base = { name: name.trim(), enabled, when: whenOf(form, hosts), prompt, ifStillGoing, whenAsked };
  // It uses no model, so nothing else can be chosen for it.
  if (does === "tell") return { ...base, does: { kind: "tell" }, model: null, withLast: false, tellMe: "always", tools: [] };
  return {
    ...base, model, withLast, tellMe, tools,
    does: does === "agent" ? { kind: "agent", workspaceId, ownCopy, mode, limits: { turns: Number(turns), minutes: Number(minutes) }, web, hosts: reaches } : { kind: "chat", projectId: projectId || null, web },
  };
}

/** The same key as Standard Webhooks writes it. What follows `st_` is the key in the base64 of addresses. */
export function signingSecret(secret: string): string {
  const key = secret.replace(/^st_/, "").replaceAll("-", "+").replaceAll("_", "/");
  return `whsec_${key.padEnd(Math.ceil(key.length / 4) * 4, "=")}`;
}

/** The MCP tools that a start in this workspace, or in none, can name. Those that ask each time cannot be among them. */
export function toolsFor(connectors: readonly Connector[], workspaceId: string | null): { full: string; label: string }[] {
  const names = serverNames(connectors, workspaceId), builtIn = connectors.find(({ transport }) => transport.type === "built-in");
  return connectors.flatMap(({ id, name, enabled, state, tools }) => {
    const called = names.get(id);
    // One that has the name of the app's own is called otherwise by the server.
    if (!enabled || state !== "ready" || called === undefined || (builtIn && called === names.get(builtIn.id))) return [];
    return tools.filter((tool) => tool.setting !== "block" && tool.asks !== "always" && tool.forModel !== false).map((tool) => ({ full: `${called}.${tool.name}`, label: `${name}: ${tool.name}` }));
  });
}
