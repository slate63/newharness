import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { deserializeMessage, type JSONRPCMessage, type Transport } from "@modelcontextprotocol/client";
import { HolderError } from "../devices/calls.ts";
import type { Devices, LinkedDevice } from "../devices/devices.ts";
import type { HolderStream } from "../devices/streams.ts";
import { UserError } from "../errors.ts";
import { oneLine } from "../notices/texts.ts";
import { Snapshots } from "../snapshots/snapshots.ts";
import { sha256 } from "../storage/ids.ts";
import { giveState } from "../workspace/engines/runner-copy.ts";
import { openFiles } from "../workspace/files.ts";

const longestLine = 32 * 1024 * 1024;
const longestLogLine = 2000;
/** How long a program has to end by itself. The computer allows it the same, and ends it then. */
const endWithin = 1500;
/** An installation that is there already is answered at once, and need not be shown. */
const showInstallAfter = 1000;
const installWithin = 330_000;
const mode = "auto-run";

/** The computer on which a program was to run is not there. It is started again once the computer is back. */
export class ComputerAway extends UserError { constructor() { super("unavailable", "The computer that runs this is not connected."); } }

type Program = { input: HolderStream; output: HolderStream; errors: HolderStream; stop: () => Promise<unknown> };

/** Speaks the protocol with a program that runs in the sandbox of another computer, one JSON message per line. */
export class RunnerTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  readonly #program: Program;
  #closed = false;
  /** Resolves when nothing more comes from the program. */
  readonly #over = Promise.withResolvers<void>();
  /** Whether it ended because the connection to the computer did. */
  lost = false;

  constructor(program: Program, log: (line: string) => void) {
    this.#program = program;
    // From now on and always, or a program that writes much there would stand still.
    void this.#logs(log);
  }
  async #logs(log: (line: string) => void): Promise<void> {
    const decoder = new StringDecoder("utf8");
    let rest = "";
    try {
      for await (const chunk of this.#program.errors.read()) {
        const lines = (rest + decoder.write(Buffer.from(chunk))).split("\n");
        rest = (lines.pop() ?? "").slice(0, longestLogLine);
        lines.filter(Boolean).forEach(log);
      }
    } catch { /* The output tells how it ended. */ }
    if (rest) log(rest);
  }
  async start(): Promise<void> { void this.#read(); }
  async #read(): Promise<void> {
    let parts: Buffer[] = [], length = 0;
    try {
      for await (const chunk of this.#program.output.read()) {
        const bytes = Buffer.from(chunk);
        let start = 0;
        for (let end = bytes.indexOf(10); end !== -1; end = bytes.indexOf(10, start)) {
          if (length + end - start > longestLine) return this.#tooLong();
          this.#line(Buffer.concat([...parts, bytes.subarray(start, end)]).toString("utf8"));
          [parts, length, start] = [[], 0, end + 1];
        }
        parts.push(bytes.subarray(start));
        length += bytes.length - start;
        if (length > longestLine) return this.#tooLong();
      }
    } catch { this.lost = !this.#closed; } finally { this.#over.resolve(); this.#ended(); }
  }
  #tooLong(): void {
    this.onerror?.(new Error("The MCP server sent a message that is too long."));
    this.#giveUp();
  }
  #line(line: string): void {
    if (!line.trim()) return;
    let message: JSONRPCMessage;
    try { message = deserializeMessage(line); } catch { this.onerror?.(new Error("The MCP server wrote something that is not a message.")); return; }
    this.onmessage?.(message);
  }
  #ended(): void { if (!this.#closed) { this.#closed = true; this.onclose?.(); } }
  /** The computer ends a program whose input breaks off. */
  #giveUp(): void { this.#program.input.end("Not needed any more."); void this.#program.stop().catch(() => undefined); }
  async send(message: JSONRPCMessage): Promise<void> {
    if (this.#closed) throw new Error("The MCP server's program has stopped.");
    await this.#program.input.write(Buffer.from(`${JSON.stringify(message)}\n`));
  }
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#program.input.end();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<true>((resolve) => { timer = setTimeout(() => resolve(true), endWithin); });
    if (await Promise.race([this.#over.promise, late])) this.#giveUp();
    clearTimeout(timer);
    this.#ended();
  }
}

/** What is to run on another computer. */
export type RunnerProgram = {
  userId: string; connectorId: string; deviceId: string;
  /** A package that has to be there first. `program` is empty where the package itself knows what to run. */
  install?: { from: "npm" | "pypi"; name: string; program: string } | undefined;
  /** With a package: only what comes after its program. */
  command: string[]; environment: Record<string, string>; hosts: string[];
  /** The files of a bundle, on this server. */
  bundle: string;
};
type Told = { log: (line: string) => void; installing: () => void; /** Takes out what the person gave, should the computer quote it. */ hide: (text: string) => string };

/**
 * MCP servers of people on other computers. Each server of each person has a folder of its own there, whose id is made from both, so that nobody shares
 * a process, an installation or a secret, also not for a server that everyone here has.
 */
export class RunnerPrograms {
  readonly #devices: () => Devices;
  readonly #userFolder: (userId: string) => string;
  /** Whose program a folder is. Nothing that a computer says decides that. */
  readonly #owners = new Map<string, { userId: string; connectorId: string; deviceId: string }>();
  constructor(parts: { devices: () => Devices; userFolder: (userId: string) => string }) { this.#devices = parts.devices; this.#userFolder = parts.userFolder; }

  static folderId(userId: string, connectorId: string): string { return `mcp-${sha256(`${userId}:${connectorId}`).slice(0, 40)}`; }
  /** One that this person may use now. */
  computer(userId: string, deviceId: string): LinkedDevice | undefined { return this.#devices().usable(userId, deviceId); }
  /** What runs in this folder on this computer, if that is where it was started. */
  ownerOf(deviceId: string, folderId: string): { userId: string; connectorId: string } | undefined { const owner = this.#owners.get(folderId); return owner?.deviceId === deviceId ? owner : undefined; }

  /** Deletes all that lies on other computers for it, which also ends its program. One that is away is told when it is back. */
  async clear(userId: string, connectorId: string): Promise<void> { const id = RunnerPrograms.folderId(userId, connectorId); this.#owners.delete(id); await this.#devices().clearWorkspace(id); }

  async start(wanted: RunnerProgram, signal: AbortSignal, told: Told): Promise<RunnerTransport> {
    const { userId, connectorId, deviceId } = wanted;
    const device = this.computer(userId, deviceId);
    // Not only within the short time in which it still counts as there: the program could not be spoken to.
    if (!device?.connected) throw new ComputerAway();
    if (!device.abilities.includes("programs")) throw new UserError("unavailable", `${device.name} cannot run MCP servers. Update NewHarness there.`);
    try { return await this.#start(device, wanted, signal, told); } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (!(error instanceof HolderError)) throw error;
      if (error.problem === "interrupted" || !device.connected) throw new ComputerAway();
      const [first = "", ...more] = told.hide(error.message).split("\n");
      more.forEach(told.log);
      throw new UserError("unavailable", oneLine(first, 400));
    }
  }
  async #start(device: LinkedDevice, { userId, connectorId, deviceId, install, command, environment, hosts, bundle }: RunnerProgram, signal: AbortSignal, { log, installing }: Told): Promise<RunnerTransport> {
    const folderId = RunnerPrograms.folderId(userId, connectorId);
    // What was deleted here has to be gone there before anything new comes.
    if (!await this.#devices().settleClear(deviceId, folderId)) throw new ComputerAway();
    signal.throwIfAborted();
    this.#owners.set(folderId, { userId, connectorId, deviceId });
    const options = { mode, signal } as const;
    if (existsSync(bundle)) await this.#giveBundle(device, folderId, userId, connectorId, bundle, signal);
    let whole = command;
    if (install) {
      const { from, name } = install;
      const show = setTimeout(installing, showInstallAfter);
      let there;
      try { there = await device.call(folderId, userId, { do: "program.install", from, name }, { mode, signal: AbortSignal.any([signal, AbortSignal.timeout(installWithin)]) }); } finally { clearTimeout(show); }
      const program = install.program || there.program;
      if (there.version) log(`Using ${name.replace(/(?<=.)@[^/]*$/, "")} ${oneLine(there.version, 60)}`);
      whole = [from === "npm" ? `/install/node_modules/.bin/${program}` : `/install/bin/${program}`, ...command];
    }
    const { input, output, errors } = await device.call(folderId, userId, { do: "program.start", command: whole, environment, hosts }, options);
    // At once: their numbers mean nothing in the next connection.
    return new RunnerTransport({ input: device.streamAt(input), output: device.streamAt(output), errors: device.streamAt(errors), stop: () => device.call(folderId, userId, { do: "program.stop" }, { mode }) }, log);
  }
  /** Its files, so that they are what the person added here, whatever became of them there. */
  async #giveBundle(device: LinkedDevice, folderId: string, userId: string, connectorId: string, bundle: string, signal: AbortSignal): Promise<void> {
    const own = join(this.#userFolder(userId), "connectors", connectorId);
    mkdirSync(own, { recursive: true });
    const store = new Snapshots(join(own, "states"));
    // Also those that an ignore file in the bundle names.
    const also: string[] = [];
    await openFiles(bundle, { caller: "unpack" }).below("", ({ path, kind, named }) => { if (kind === "file" && named) also.push(path); });
    const taken = await store.of("bundle", bundle).take({ also, signal });
    signal.throwIfAborted();
    if ("missed" in taken) throw new UserError("unavailable", taken.reason);
    await giveState(device, { folderId, ownerId: userId, conversationId: null }, store, "bundle", taken.snapshot, signal);
    await store.clean(new Set([taken.snapshot]));
  }
}
