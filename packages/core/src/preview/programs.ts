import type { Duplex } from "node:stream";
import { stripVTControlCharacters } from "node:util";
import { notFound, UserError } from "../errors.ts";
import type { Services } from "../server/services.ts";
import { terminals } from "../terminals/terminals.ts";
import type { UserSpace } from "../users/space.ts";
import { lastPrinted } from "../workspace/engines/background.ts";
import { isOpenable } from "../workspace/ports.ts";
import { ProgramCookies } from "./cookies.ts";

/** Connections of one preview to its program at the same time. The next ones wait, up to a number. */
const mostAtOnce = 64;
const mostWaiting = 256;
const lookAgainAfter = 2000;
const linesShown = 20;
const mostShown = 4000;

/**
 * Whether a server offers this at all. `tests/browser-proofs/preview.spec.ts` shows in real browsers that a hostile program reaches neither the person's
 * account nor anything else through its preview. Should one ever get out, this is the switch: without it no command and no terminal has a door.
 */
export const programsReady: boolean = false;
export const noPrograms = "Programs cannot be previewed on this server.";
export const stopped = "The program has stopped.";
export const nothingAnswers = (port: number): string => `Nothing answers on port ${port} yet.`;

/** A program of the person's own that runs now: a command in the background, or what runs in a terminal. Wherever it runs, this is all that a preview knows of it. */
export type Program = {
  isRunning: () => boolean;
  /** A connection to one of its ports, paused. Undefined when nothing answers there. */
  connect: (port: number) => Promise<Duplex | undefined>;
  /** What it printed last. */
  lastLines: () => Promise<string>;
};

const endOf = (text: string): string => stripVTControlCharacters(text).replace(/\r\n?/g, "\n").trimEnd().split("\n").slice(-linesShown).join("\n").slice(-mostShown);

/**
 * The program that a handle names: with a conversation that of a command in its background, without one a terminal. Both must belong to this person and
 * this workspace. The handles of commands are the same in every conversation, so without its conversation such a one names nothing.
 */
export function findProgram(s: Pick<Services, "spaces" | "workspaces">, space: UserSpace, { workspaceId, conversationId, handle, port }: { workspaceId: string; conversationId?: string | undefined; handle: string; port: number }): Program {
  let program: Program;
  if (conversationId === undefined) {
    const all = terminals(s);
    const terminal = () => all.list(space, workspaceId).find((each) => each.id === handle);
    if (!terminal()) throw notFound("terminal");
    program = {
      isRunning: () => { try { return terminal()?.state === "running"; } catch { return false; } },
      connect: (wanted) => all.openPort(space, handle, wanted),
      lastLines: async () => endOf(all.printed(space, handle)),
    };
  } else {
    if (space.conversation(conversationId).workspaceId !== workspaceId) throw notFound("conversation");
    const workspace = s.workspaces.opened(conversationId);
    const command = workspace?.background().find((each) => each.handle === handle);
    if (!workspace || !command) throw notFound("background command");
    // When the commands of a conversation move elsewhere, the handles are given out again from the first.
    const now = () => workspace.background().find((each) => each.handle === handle && each.startedAt === command.startedAt);
    program = {
      isRunning: () => now()?.running ?? false,
      connect: async (wanted) => (now()?.running ? workspace.openPort(handle, wanted) : undefined),
      lastLines: async () => endOf((await lastPrinted(workspace, command, mostShown * 4)).text),
    };
  }
  if (!program.isRunning()) throw new UserError("conflict", stopped);
  // Asked last, so that a program of somebody else is not there, whatever else holds.
  if (!s.workspaces.doors) throw new UserError("unavailable", noPrograms);
  if (!isOpenable(port)) throw new UserError("invalid", `Port ${port} cannot be previewed.`);
  return program;
}

/** Something that ends when the preview does. */
type Held = { destroy: () => unknown; once: (event: "close", listener: () => void) => unknown };

/** A program while one preview shows it: whether it answers, its cookies, and what is open to it. */
export class ShownProgram {
  readonly port: number;
  readonly cookies = new ProgramCookies();
  readonly #program: Program;
  readonly #isShown: () => boolean;
  readonly #changed: () => void;
  readonly #open = new Set<Held>();
  readonly #waiting: ((leave: (() => void) | undefined) => void)[] = [];
  #used = 0;
  #answers = false;
  #isOver = false;
  #timer: NodeJS.Timeout | undefined;
  /** `isShown`: whether a page shows it now. `changed` is told when the port begins to answer, or answers no more. */
  constructor(program: Program, port: number, isShown: () => boolean, changed: () => void) { this.#program = program; this.port = port; this.#isShown = isShown; this.#changed = changed; }

  get state(): "ready" | "waiting" { return this.#answers ? "ready" : "waiting"; }
  get isRunning(): boolean { return this.#program.isRunning(); }
  get isInUse(): boolean { return this.#open.size > 0; }
  lastLines(): Promise<string> { return this.#program.lastLines().catch(() => ""); }

  /** Whether something answers on its port now. */
  async look(): Promise<void> { (await this.connect(this.port))?.destroy(); }
  /** `port` can be another one of the same program. */
  async connect(port: number): Promise<Duplex | undefined> {
    if (this.#isOver) return undefined;
    const connection = await this.#program.connect(port).catch(() => undefined);
    if (this.#isOver) { connection?.destroy(); return undefined; }
    // It can break at any moment, also before anybody listens.
    connection?.on("error", () => connection.destroy());
    if (port === this.port) this.#note(connection !== undefined);
    return connection;
  }
  #note(answers: boolean): void {
    const isNew = this.#answers !== answers;
    this.#answers = answers;
    if (isNew) this.#changed();
    this.lookLater();
  }
  /** Until its port answers it is looked at again and again, for as long as a page shows it. */
  lookLater(): void {
    if (this.#timer || this.#answers || this.#isOver || !this.#isShown()) return;
    this.#timer = setTimeout(() => { void this.look().finally(() => { this.#timer = undefined; this.lookLater(); }); }, lookAgainAfter).unref();
  }

  /** A place among the connections of this preview, once one is free. What it gives is called to leave it. Undefined when too many wait, or it is over. */
  enter(): Promise<(() => void) | undefined> {
    if (this.#isOver || this.#waiting.length >= mostWaiting) return Promise.resolve(undefined);
    if (this.#used >= mostAtOnce) return new Promise((resolve) => { this.#waiting.push(resolve); });
    this.#used += 1;
    return Promise.resolve(this.#leaving());
  }
  #leaving(): () => void {
    let isIn = true;
    return () => {
      if (!isIn) return;
      isIn = false;
      const next = this.#waiting.shift();
      if (next) next(this.#leaving()); else this.#used -= 1;
    };
  }
  /** Ends this with the preview. */
  hold(connection: Held): void {
    if (this.#isOver) { connection.destroy(); return; }
    this.#open.add(connection);
    connection.once("close", () => this.#open.delete(connection));
  }
  end(): void {
    this.#isOver = true;
    clearTimeout(this.#timer);
    for (const connection of [...this.#open]) connection.destroy();
    for (const next of this.#waiting.splice(0)) next(undefined);
  }
}
