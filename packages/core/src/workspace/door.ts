import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { newId } from "../storage/ids.ts";
import { isOpenable } from "./ports.ts";

/**
 * Whether programs that run in the sandbox can be reached at all, here and on every runner. `tests/browser-proofs/preview.spec.ts` shows in real browsers
 * that a hostile program reaches neither the person's account nor anything else through its preview. Should one ever get out, this is the switch: without
 * it no command and no terminal has a door.
 */
export const programsReady: boolean = true;

/** Of one door at a time, whatever they are for. A command can call the socket without our program, so these are the core's own. */
const mostOpen = 80;
const mostIdle = 8;
const largestHead = 1024;
const headWithin = 5000;
/** For the whole way to a port. */
const answerWithin = 5000;
/** A caller that says neither "ok" nor "no" is passed over this often. */
const mostTries = 4;

type Door = {
  /** The conversation it belongs to, as the engine names it. */
  group: string;
  path: string;
  server: Server;
  /** Ports of other commands that its sandbox has on 127.0.0.1. */
  offered: ReadonlySet<number>;
  open: Set<Duplex>;
  /** `leave` ends the watch over it while it waits. */
  idle: { socket: Duplex; leave: () => void }[];
  waiting: Set<(socket: Duplex | undefined) => void>;
};

const refuse = (socket: Duplex, status: string): void => { socket.end(`HTTP/1.1 ${status}\r\nconnection: close\r\n\r\n`); setTimeout(() => socket.destroy(), 1000).unref(); };
/** Two connections become one. When one is gone the other goes too. */
function joinBoth(one: Duplex, other: Duplex): void {
  one.once("close", () => other.destroy());
  other.once("close", () => one.destroy());
  one.pipe(other).pipe(one);
  if (one.destroyed || other.destroyed) { one.destroy(); other.destroy(); }
}
/** Asks a waiting caller for a port of its sandbox. "gone": it was no use, and another may be. */
function ask(socket: Duplex, port: number, within: number): Promise<"ok" | "no" | "gone"> {
  return new Promise((resolve) => {
    if (socket.destroyed) { resolve("gone"); return; }
    let said = Buffer.alloc(0);
    const finish = (answer: "ok" | "no" | "gone", rest?: Buffer) => {
      clearTimeout(timer);
      socket.off("data", take).off("end", gone).off("close", gone);
      socket.pause();
      if (answer !== "ok") socket.destroy();
      else if (rest?.length) socket.unshift(rest);
      resolve(answer);
    };
    const gone = () => finish("gone");
    const take = (chunk: Buffer) => {
      said = Buffer.concat([said, chunk]);
      if (said.length < 3) return;
      const word = said.toString("latin1", 0, 3);
      finish(word === "ok\n" ? "ok" : word === "no\n" ? "no" : "gone", said.subarray(3));
    };
    const timer = setTimeout(gone, Math.max(0, within));
    socket.on("data", take).once("end", gone).once("close", gone);
    // It was paused, and a listener alone does not end that.
    socket.resume();
    socket.write(`HTTP/1.1 200 ${port}\r\n\r\n`);
  });
}

/**
 * The way in to ports that commands open in the sandbox. The core never opens anything that a command could have put there: it listens on a
 * socket of its own for each command, outside every folder that a command can write to, and `door.py` in the sandbox calls it. A command
 * reaches only the socket of its own sandbox, and through it only the ports that were shared in its own conversation before it began.
 */
export class Doors {
  readonly #folder: string;
  readonly #doors = new Map<string, Door>();
  /** For each conversation, which command has a port. */
  readonly #shared = new Map<string, Map<number, string>>();
  /** `folder` is the core's own and is emptied first. */
  constructor(folder: string) {
    this.#folder = folder;
    rmSync(folder, { recursive: true, force: true });
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  }

  /** One for each command. `listen` are the ports its sandbox gets on 127.0.0.1. */
  async make(key: string, group: string): Promise<{ socket: string; listen: number[] }> {
    if (this.#doors.has(key)) throw new Error("There is a door of that name already.");
    const listen = this.portsOf(group);
    const server = createServer({ maxHeaderSize: largestHead }, (request) => { request.socket.destroy(); });
    const path = join(this.#folder, `${newId().slice(-12)}.sock`);
    const door: Door = { group, path, server, offered: new Set(listen), open: new Set(), idle: [], waiting: new Set() };
    this.#doors.set(key, door);
    server.maxConnections = mostOpen;
    const timers = new WeakMap<Duplex, NodeJS.Timeout>();
    server.on("clientError", (_error, socket) => { socket.destroy(); });
    server.on("connection", (socket) => {
      door.open.add(socket);
      timers.set(socket, setTimeout(() => socket.destroy(), headWithin).unref());
      socket.on("error", () => socket.destroy());
      socket.once("close", () => { clearTimeout(timers.get(socket)); door.open.delete(socket); door.idle = door.idle.filter((each) => each.socket !== socket); });
    });
    server.on("connect", (request, socket, head) => {
      clearTimeout(timers.get(socket));
      const port = /^port:([1-9]\d{3,4})$/.exec(request.url ?? "")?.[1];
      if (port !== undefined) void this.#pass(door, Number(port), socket, head);
      else if (request.url === "idle:0" && !head.length) this.#keep(door, socket);
      else socket.destroy();
    });
    try {
      await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(path, resolve); });
      if (this.#doors.get(key) !== door) throw new Error("The door was closed while it was made.");
      chmodSync(path, 0o600);
    } catch (error) { this.close(key); server.close(); throw error; }
    return { socket: path, listen };
  }

  /** A caller that waits until a port of its sandbox is wanted. */
  #keep(door: Door, socket: Duplex): void {
    const [next] = door.waiting;
    if (next) { next(socket); return; }
    if (door.idle.length >= mostIdle) { socket.destroy(); return; }
    // One that speaks before it is asked is none of ours, and only one that is read is noticed when it goes.
    const drop = () => socket.destroy();
    socket.on("data", drop).on("end", drop);
    door.idle.push({ socket, leave: () => { socket.off("data", drop).off("end", drop); socket.pause(); } });
  }
  #take(door: Door, within: number): Promise<Duplex | undefined> {
    const ready = door.idle.shift();
    if (ready) { ready.leave(); return Promise.resolve(ready.socket); }
    return new Promise((resolve) => {
      const finish = (socket: Duplex | undefined) => { clearTimeout(timer); door.waiting.delete(finish); resolve(socket); };
      const timer = setTimeout(finish, Math.max(0, within), undefined);
      door.waiting.add(finish);
    });
  }
  /** A command called a port of another command of its conversation. */
  async #pass(door: Door, port: number, socket: Duplex, head: Buffer): Promise<void> {
    const owner = door.offered.has(port) ? this.#shared.get(door.group)?.get(port) : undefined;
    if (owner === undefined) { refuse(socket, "403 Forbidden"); return; }
    const other = await this.connect(owner, port);
    if (!other) { refuse(socket, "502 Bad Gateway"); return; }
    if (socket.destroyed) { other.destroy(); return; }
    socket.write("HTTP/1.1 200 OK\r\n\r\n");
    if (head.length) other.write(head);
    joinBoth(socket, other);
  }

  /** A connection to a port that a command opened; undefined when nothing answers there within 5 seconds. It is paused, so that nothing is lost: pipe it, or listen and resume it. */
  async connect(key: string, port: number): Promise<Duplex | undefined> {
    const door = this.#doors.get(key);
    // A port it was given from another command only leads back to that one.
    if (!door || !isOpenable(port) || door.offered.has(port)) return undefined;
    const until = Date.now() + answerWithin;
    for (let tries = 0; tries < mostTries && Date.now() < until; tries++) {
      const socket = await this.#take(door, until - Date.now());
      if (!socket) return undefined;
      const answer = await ask(socket, port, until - Date.now());
      if (answer === "ok") return socket;
      if (answer === "no") return undefined;
    }
    return undefined;
  }
  /** From now on commands of the same conversation that begin reach this port of this command. The newest command that has a port counts. */
  share(key: string, port: number): void {
    const door = this.#doors.get(key);
    if (!door || !isOpenable(port) || door.offered.has(port)) return;
    this.#shared.set(door.group, (this.#shared.get(door.group) ?? new Map<number, string>()).set(port, key));
  }
  portsOf(group: string): number[] { return [...(this.#shared.get(group)?.keys() ?? [])]; }
  close(key: string): void {
    const door = this.#doors.get(key);
    if (!door) return;
    this.#doors.delete(key);
    const shared = this.#shared.get(door.group);
    for (const [port, owner] of shared ?? []) if (owner === key) shared?.delete(port);
    if (!shared?.size) this.#shared.delete(door.group);
    door.server.close();
    for (const socket of door.open) socket.destroy();
    for (const finish of door.waiting) finish(undefined);
    rmSync(door.path, { force: true });
  }
  closeAll(): void { for (const key of [...this.#doors.keys()]) this.close(key); }
}
