import { posix } from "node:path";
import type { ConversationEvent, HookPoint, PendingRequest } from "@newharness/protocol";
import type { AddedText, CheckedCall } from "../conversation/engine.ts";
import { asSource, quoteTag } from "../conversation/source.ts";
import type { EventOf, StoredConversation } from "../conversation/store.ts";
import { capText } from "../conversation/tokens.ts";
import { UserError } from "../errors.ts";
import { within } from "../online/fetch-page.ts";
import { rootOf } from "../online/root.ts";
import type { Services } from "../server/services.ts";
import type { ToolContext, ToolOutput } from "../tools/tool.ts";
import type { UserSpace } from "../users/space.ts";
import { tellAddress } from "./address.ts";
import { changedSince, check, type Checked } from "./check.ts";
import { runCommand } from "./command.ts";
import { type HookAnswer, matches } from "./format.ts";
import { hooksOf, type HeldHook } from "./store.ts";
import type { Happened } from "./told.ts";

type Notice = EventOf<"notice">["body"];
type Append = (notice: Notice) => unknown;

/** What one hook may tell the model. */
const mostTokens = 1000;
const failuresAllowed = 3;
const mostRounds = 3;
/** A hook that does not listen to a stop is left behind. */
const secondsOf = ({ seconds, point }: Pick<HeldHook, "seconds" | "point">): number => Math.min(120, seconds ?? (point === "before-tool" || point === "after-tool" ? 10 : 60));
/** A check asks a model several times, so its rounds are its limit and not the clock of a command. */
const longestCheckMs = 30 * 60_000;

/** Only the app and the person themselves speak without quotation. */
const isOwn = ({ shape, action }: HeldHook): boolean => shape === null && (action.kind === "note" || action.kind === "refuse");
const said = (hook: HeldHook, text: string): string => (isOwn(hook) ? quoteTag(text, "notice") : asSource(`hook ${hook.name}`, capText(text, mostTokens, "").text));
const goOnLabel = ({ id }: Pick<HeldHook, "id">): string => `go-on:hook:${id} `;
/** Written after the hooks of a message have run, so that a restart does not run them again. */
const doneLabel = (eventId: string): string => `shown:hooks:${eventId}`;
/** A line for the person alone. */
const lineLabel = "shown:hook";
/** The report of a check, which its first line sums up. */
const reportLabel = "shown:hook-report";

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

export class HookRunner {
  readonly #s: Services;
  readonly #closing: AbortSignal;
  /** Failures in a row of each hook, by the conversation that the person sees. */
  readonly #failures = new Map<string, Map<string, number>>();
  /** Requests that the point `question` was told of. */
  readonly #told = new Map<string, Set<string>>();
  constructor(services: Services, closing: AbortSignal) { this.#s = services; this.#closing = closing; }

  forget(conversationId: string): void { this.#failures.delete(conversationId); this.#told.delete(conversationId); }

  #show(space: UserSpace, rootId: string, text: string, label = lineLabel): void {
    if (space.has(rootId)) this.#s.engine.append(space, rootId, "notice", { label, text });
  }
  /** Those for a point, without the paused ones. Says it when one was switched off because its content is another now. */
  #at(space: UserSpace, conversation: StoredConversation, rootId: string, point: HookPoint): HeldHook[] {
    const { hooks, changed } = hooksOf(this.#s).at(space, conversation, point);
    for (const { name } of changed) this.#show(space, rootId, `The hook "${name}" changed, so it is off until you agree again.`);
    if (changed.length) {
      this.#s.bus.toUser(space.id, { type: "hooks.changed" });
      this.#s.network.apply().catch((error: unknown) => this.#s.config.log(`Hooks: ${String(error)}`));
    }
    const failures = this.#failures.get(rootId);
    return hooks.filter(({ id, required }) => required || (failures?.get(id) ?? 0) < failuresAllowed);
  }
  #failed(space: UserSpace, rootId: string, hook: HeldHook, reason: string | null, seconds: number): void {
    const { id, name, required } = hook;
    const failures = this.#failures.get(rootId) ?? new Map<string, number>();
    this.#failures.set(rootId, failures);
    const count = (failures.get(id) ?? 0) + 1;
    failures.set(id, count);
    // The model hears of a required one in the refusal, and the person sees that.
    if (required) return;
    this.#show(space, rootId, reason === null ? `The hook "${name}" did not finish in ${seconds} seconds, so it was skipped.` : `The hook "${name}" failed, so it was skipped: ${reason}`);
    if (count === failuresAllowed) this.#show(space, rootId, `The hook "${name}" failed three times and is paused here.`);
  }

  /** Does what one hook says, within its time. `failed` is told to the person here, so that whoever asked only has to pass over it. */
  async #do(space: UserSpace, conversation: StoredConversation, hook: HeldHook, happened: Happened, signal: AbortSignal): Promise<HookAnswer> {
    const { action } = hook;
    if (action.kind === "note") return { text: action.text };
    if (action.kind === "refuse") return { refuse: action.reason };
    // A check has a way of its own.
    if (action.kind === "helper") return {};
    const seconds = secondsOf(hook);
    const clock = AbortSignal.timeout(seconds * 1000);
    const both = AbortSignal.any([signal, clock]);
    let answer: HookAnswer & { late?: true };
    try {
      answer = await within(async () => {
        if (action.kind === "address") return tellAddress(this.#s, space, hook, happened, both);
        // Whoever only plans runs nothing. Read again, because the mode can have changed.
        if (space.conversation(conversation.id).mode === "plan") return hook.required ? { failed: "commands do not run in plan mode" } : {};
        const workspace = this.#s.workspaces.for(space, conversation);
        await workspace.takeTurn?.(both, () => {});
        return runCommand(workspace, hook, happened, { signal: both, timeoutMs: seconds * 1000 });
      }, both);
    } catch (error) {
      if (signal.aborted) return {};
      if (clock.aborted) answer = { late: true };
      else {
        if (!(error instanceof UserError)) this.#s.config.log(`Hook: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
        answer = { failed: (error instanceof Error ? error.message : String(error)).replace(/\s+/g, " ").slice(0, 200) };
      }
    }
    if (signal.aborted) return {};
    if (answer.late || answer.failed !== undefined) {
      this.#failed(space, happened.root.id, hook, answer.late ? null : (answer.failed ?? ""), seconds);
      return { failed: answer.failed ?? "too slow" };
    }
    this.#failures.get(happened.root.id)?.delete(hook.id);
    return answer;
  }

  async atMessage(space: UserSpace, conversation: StoredConversation, event: EventOf<"user">, first: boolean, append: Append, signal: AbortSignal): Promise<void> {
    const { id } = conversation;
    if (space.storeFor(id).path(id).some((each) => each.kind === "notice" && each.body.label === doneLabel(event.id))) return;
    let any = false;
    for (const point of first ? (["start", "message"] as const) : (["message"] as const)) {
      for (const hook of this.#at(space, conversation, id, point)) {
        any = true;
        const { text, heldBack } = await this.#do(space, conversation, hook, { root: conversation, prompt: event.body.text, state: "sent" }, signal);
        if (signal.aborted) return;
        if (heldBack) this.#show(space, id, `The hook "${hook.name}" wanted to hold your message back. This app does not do that.`);
        if (text) append({ label: `hook:${hook.name}`, text: said(hook, text), ...(isOwn(hook) ? {} : { outside: true }) });
      }
    }
    if (any) append({ label: doneLabel(event.id), text: "" });
  }

  #callOf(space: UserSpace, conversation: StoredConversation, { id, name, args }: CheckedCall): NonNullable<Happened["call"]> & { text?: string } {
    const given = record(args);
    const workspace = this.#s.workspaces.for(space, conversation);
    /** As the tool itself will read it. One that it will refuse is still compared. */
    const whole = (path: string): string => { let found: string; try { found = workspace.resolve(path).path; } catch { found = posix.resolve("/workspace", path); } return found.normalize("NFC"); };
    const paths = ["read", "edit", "write", "search"].includes(name) ? [given.path, given.move_to].filter((path) => typeof path === "string").map(whole) : [];
    if (name === "search" && !paths.length) paths.push("/workspace");
    if (name === "run") return { id, name, args, paths, text: String(given.command ?? "") };
    if (name === "call_tool") {
      const asked = String(given.name ?? "");
      // A tool can be called by its name alone.
      const full = this.#s.connectors.readyNow(space.id, conversation.workspaceId).find((each) => each.full === asked || each.tool.name === asked)?.full;
      return { id, name, args: full ? { ...given, name: full } : args, paths, text: full ?? asked };
    }
    return { id, name, args, paths };
  }
  #forCall(space: UserSpace, conversation: StoredConversation, point: "before-tool" | "after-tool", call: CheckedCall): { hooks: HeldHook[]; happened: Happened } | undefined {
    const rootId = rootOf(space, conversation.id);
    const all = this.#at(space, conversation, rootId, point);
    if (!all.length) return undefined;
    const its = this.#callOf(space, conversation, call);
    return { hooks: all.filter((hook) => matches(hook, its)), happened: { root: space.conversation(rootId), call: its } };
  }
  async beforeTool(space: UserSpace, conversation: StoredConversation, call: CheckedCall, signal: AbortSignal): Promise<{ refuse?: AddedText }> {
    const found = this.#forCall(space, conversation, "before-tool", call);
    for (const hook of found?.hooks ?? []) {
      const { refuse, failed } = await this.#do(space, conversation, hook, { ...(found as { happened: Happened }).happened, state: "asked" }, signal);
      if (signal.aborted) return {};
      if (failed !== undefined && hook.required) return { refuse: { text: `The check "${quoteTag(hook.name, "notice")}" could not run, so this was not done.`, outside: false } };
      if (refuse === undefined) continue;
      return { refuse: isOwn(hook) ? { text: `Refused by the rule "${hook.name}": ${refuse}`, outside: false } : { text: `Refused by the rule "${hook.name}":\n${said(hook, refuse)}`, outside: true } };
    }
    return {};
  }
  async afterTool(space: UserSpace, conversation: StoredConversation, call: CheckedCall, result: ToolOutput, signal: AbortSignal): Promise<{ add?: AddedText[] }> {
    const add: AddedText[] = [];
    const found = this.#forCall(space, conversation, "after-tool", call);
    if (!found) return {};
    const { hooks, happened } = found;
    if (happened.call) happened.call.result = result.text;
    for (const hook of hooks) {
      const { text } = await this.#do(space, conversation, hook, { ...happened, state: result.ok === false ? "failed" : "ok" }, signal);
      if (signal.aborted) break;
      if (text) add.push({ text: isOwn(hook) ? `<notice>${said(hook, text)}</notice>` : said(hook, text), outside: !isOwn(hook) });
    }
    return { add };
  }

  async atEnd(space: UserSpace, conversation: StoredConversation, context: Pick<ToolContext, "conversation" | "signal" | "outputCap" | "ask">): Promise<{ goOn?: Notice }> {
    const { id } = conversation, { signal } = context;
    const hooks = this.#at(space, conversation, id, "end");
    if (!hooks.length) return {};
    const path = space.storeFor(id).path(id);
    const from = path.findLastIndex((event) => event.kind === "user");
    const message = path[from];
    if (message?.kind !== "user") return {};
    const since = path.slice(from + 1);
    const goneOn = (label: string): number => since.filter((event: ConversationEvent) => event.kind === "notice" && event.body.label.startsWith(label)).length;
    const last = since.findLast((event) => event.kind === "assistant");
    for (const hook of hooks) {
      const before = goneOn(goOnLabel(hook));
      const label = `${goOnLabel(hook)}${hook.name}`;
      if (hook.action.kind === "helper") {
        const goOn = await this.#check(space, conversation, hook, message, path, before, context);
        if (signal.aborted) return {};
        if (goOn) return { goOn: { label, ...goOn } };
        continue;
      }
      const { kind } = hook.action;
      if (kind === "note" && before) continue;
      const { text } = await this.#do(space, conversation, hook, { root: conversation, state: "done", reply: last?.kind === "assistant" ? last.body.text : "", ...(goneOn("go-on:hook:") ? { goingOn: true } : {}) }, signal);
      if (signal.aborted) return {};
      if (!text) continue;
      if (before >= mostRounds) { this.#show(space, id, `The hook "${hook.name}" still wants more after ${mostRounds} rounds. The work ends here.`); continue; }
      return { goOn: { label, text: said(hook, text), ...(isOwn(hook) ? {} : { outside: true }) } };
    }
    return {};
  }
  /** Has the work looked at. What it found sends the model on, until its rounds are used up. */
  async #check(space: UserSpace, conversation: StoredConversation, hook: HeldHook, message: EventOf<"user">, path: readonly ConversationEvent[], before: number, context: Pick<ToolContext, "conversation" | "signal" | "outputCap" | "ask">): Promise<Omit<Notice, "label"> | undefined> {
    const { id, mode } = conversation;
    if (hook.action.kind !== "helper" || mode === "plan" || before >= hook.action.rounds) return undefined;
    const { helper, rounds } = hook.action;
    let found: Checked | { failed: string } | undefined;
    const signal = AbortSignal.any([context.signal, AbortSignal.timeout(longestCheckMs)]);
    try {
      const paths = await changedSince(this.#s, space, id, message, path);
      if (!paths || signal.aborted) return undefined;
      found = await check(this.#s, space, conversation, hook, paths, context, signal);
    } catch (error) {
      if (context.signal.aborted) return undefined;
      found = { failed: (error instanceof Error ? error.message : String(error)).slice(0, 200) };
    }
    if (!found || context.signal.aborted) return undefined;
    if ("failed" in found) { this.#failed(space, id, hook, found.failed, 0); return undefined; }
    this.#failures.get(id)?.delete(hook.id);
    if (found.passed) { this.#show(space, id, `Checked by ${helper}: passed`); return undefined; }
    if (before + 1 >= rounds) {
      this.#show(space, id, `${helper} still finds something after ${rounds} ${rounds === 1 ? "round" : "rounds"}. Read its report.\n\n${found.report}`, reportLabel);
      return undefined;
    }
    return { text: `The user has this work checked by ${helper}, and it did not pass. Repair what is right in this report, then finish.\n${asSource(`hook ${hook.name}`, capText(found.report, mostTokens, "").text)}`, outside: true, ...(found.private.length ? { private: found.private } : {}) };
  }

  /** Tells addresses that the work waits for the person, once for each thing it waits for. */
  waiting(space: UserSpace, conversationId: string, pending: readonly PendingRequest[]): void {
    const told = this.#told.get(conversationId) ?? new Set<string>();
    const fresh = pending.filter(({ id }) => !told.has(id));
    // Only what is still open is remembered.
    this.#told.set(conversationId, new Set(pending.map(({ id }) => id)));
    if (!fresh.length || !space.has(conversationId)) return;
    const conversation = space.conversation(conversationId);
    void (async () => {
      const hooks = this.#at(space, conversation, conversationId, "question");
      for (const request of fresh) {
        const question = request.kind === "question" ? request.question : "title" in request ? request.title : "";
        for (const hook of hooks) await this.#do(space, conversation, hook, { root: conversation, question: String(question), state: "waiting" }, this.#closing);
      }
    })().catch((error: unknown) => this.#s.config.log(`Hook: ${String(error)}`));
  }
}

/** Whether a hook brought text into the conversation that the person did not write. */
export const holdsHookText = (space: UserSpace, id: string): boolean => space.storeFor(id).path(id).some((event) =>
  (event.kind === "notice" && event.body.outside === true) || (event.kind === "tool" && (event.body.detail as { addedOutside?: boolean } | null | undefined)?.addedOutside === true));
/** What checks read of the person's own, whose reports are in the conversation. */
export const readByChecks = (space: UserSpace, id: string): string[] => space.storeFor(id).path(id).flatMap((event) => (event.kind === "notice" ? (event.body.private ?? []) : []));
