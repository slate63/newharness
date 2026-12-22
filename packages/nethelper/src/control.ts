import { connect, createServer, type Server, type Socket } from "node:net";
import type { ConnectionRecord } from "./egress.ts";
import { closedPolicy, type EgressPolicy } from "./policy.ts";

/** Splits a stream into JSON lines, ignoring anything that does not parse. */
function onLines(socket: Socket, handle: (value: unknown) => void): void {
  let rest = "";
  socket.setEncoding("utf8");
  socket.on("data", (chunk: string) => {
    const lines = (rest + chunk).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      try { handle(JSON.parse(line)); } catch { /* not a message */ }
    }
  });
  socket.on("error", () => socket.destroy());
}

/** Helper side: takes the policy from the core and gives it the connection log. Closed until told otherwise. */
export function createControlServer(): { server: Server; policy: () => EgressPolicy; record: (entry: ConnectionRecord) => void } {
  let policy = closedPolicy;
  let core: Socket | undefined;
  const waiting: string[] = [];
  const server = createServer((socket) => {
    core?.destroy();
    core = socket;
    for (const line of waiting.splice(0)) socket.write(line);
    onLines(socket, (value) => {
      const message = value as { policy?: EgressPolicy };
      if (message.policy) {
        policy = message.policy;
        socket.write('{"applied":true}\n');
      }
    });
    socket.on("close", () => {
      if (core === socket) { core = undefined; policy = closedPolicy; }
    });
  });
  const record = (entry: ConnectionRecord) => {
    const line = `${JSON.stringify({ entry })}\n`;
    if (core) core.write(line);
    else if (waiting.push(line) > 1000) waiting.shift();
  };
  return { server, policy: () => policy, record };
}

export type HelperControl = { apply: (policy: EgressPolicy) => Promise<void>; close: () => void };

/** Core side. Waits for the helper to appear, and gives it the policy again whenever it comes back. */
export function connectControl(path: string, onRecord: (entry: ConnectionRecord) => void): Promise<HelperControl> {
  return new Promise((ready) => {
    let latest: EgressPolicy | undefined;
    let socket: Socket | undefined;
    let closed = false;
    let pending: (() => void)[] = [];
    const send = () => socket?.write(`${JSON.stringify({ policy: latest })}\n`);
    const open = () => {
      if (closed) return;
      const attempt = connect(path);
      attempt.once("connect", () => {
        socket = attempt;
        if (latest) send();
        ready(control);
      });
      onLines(attempt, (value) => {
        const message = value as { entry?: ConnectionRecord; applied?: boolean };
        if (message.entry) onRecord(message.entry);
        if (message.applied) { const waiting = pending; pending = []; waiting.forEach((done) => done()); }
      });
      attempt.once("close", () => { if (socket === attempt) socket = undefined; setTimeout(open, 250); });
    };
    const control: HelperControl = {
      // Policies are whole, so the newest one answers for every earlier call.
      apply: (policy) => new Promise((done) => { latest = policy; pending.push(done); send(); }),
      close: () => { closed = true; socket?.destroy(); },
    };
    open();
  });
}
