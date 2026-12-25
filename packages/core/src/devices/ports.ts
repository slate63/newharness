import { Duplex } from "node:stream";
import type { HolderResult } from "@newharness/protocol/holder";
import type { LinkedDevice } from "./devices.ts";
import type { HolderStream } from "./streams.ts";

/** Connections to programs on one computer at the same time, for each person and in all. What they bring waits in the room that all streams of the computer share. */
const mostEach = 96;
const mostInAll = 128;
/** The computer itself gives up after 5 seconds. */
const answerWithin = 15_000;
const open = new Map<string, Map<string, number>>();

/** A stream as a connection. It is paused until somebody reads. */
function connectionOf(stream: HolderStream): Duplex {
  const incoming = stream.read();
  const connection: Duplex = new Duplex({
    read: () => { incoming.next().then(({ done, value }) => { connection.push(done ? null : value); }, (error: Error) => { connection.destroy(error); }); },
    write: (chunk: Buffer, _encoding, done) => { stream.write(chunk).then(() => done(), done); },
    final: (done) => { stream.end(); done(); },
    destroy: (error, done) => { stream.end("This connection was closed."); done(error); },
  });
  return connection;
}

/**
 * A connection to a port of one program there: a command of this conversation, or without one a terminal. The computer reaches it through the door of that
 * program's own sandbox. Undefined when nothing answers.
 */
export async function openRunnerPort(device: LinkedDevice, of: { workspaceId: string; userId: string; conversationId: string | null; handle: string }, port: number): Promise<Duplex | undefined> {
  const { workspaceId, userId, conversationId, handle } = of;
  const all = open.get(device.id) ?? new Map<string, number>();
  const own = all.get(userId) ?? 0;
  if (!device.online || own >= mostEach || [...all.values()].reduce((sum, each) => sum + each, 0) >= mostInAll) return undefined;
  open.set(device.id, all.set(userId, own + 1));
  const leave = () => { const left = (all.get(userId) ?? 1) - 1; if (left) all.set(userId, left); else all.delete(userId); if (!all.size && open.get(device.id) === all) open.delete(device.id); };
  let connection: Duplex | undefined;
  try {
    await device.call(workspaceId, userId, { do: "port.open", handle, port }, {
      mode: "auto-run", conversationId, signal: AbortSignal.timeout(answerWithin),
      onAnswer: async (answer, { late }) => {
        // Nobody waits for it any more.
        if (late) return "again";
        if (answer && "value" in answer) connection = connectionOf(device.streamAt((answer.value as HolderResult<"port.open">).stream));
        return "done";
      },
    });
  } catch { /* Nothing answers, or the computer is away. */ }
  if (!connection || connection.destroyed) { leave(); return undefined; }
  connection.once("close", leave);
  return connection;
}
