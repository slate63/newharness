import { connect, createServer, type Server, type Socket } from "node:net";
import { type ConnectionRecord, resolveAll } from "./egress.ts";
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

/** What the helper needs to answer at an address of the person's own on a home network. */
export type AddressSetting = {
  /** The names it answers to besides those of the home network. The first is the one people are sent to. */
  hosts: string[];
  /** Whose word counts for where a request came from. */
  proxies: string[];
  tls: { cert: string; key: string } | null;
  /** The certificate of an address that is being tried. Only connections that ask for a name of its own get it, unless there is no other. */
  tried?: { cert: string; key: string } | null;
  /** Whether it also answers without encryption while the certificate is valid. */
  plain: boolean;
};

export type ControlOptions = {
  /** Takes the setting or throws. A server whose address is set where it is started has none. */
  useAddress?: (setting: AddressSetting) => void;
  /** For tests, as in the way out. */
  resolve?: (name: string) => Promise<string[]>;
};

/** Helper side: takes the policy and the address from the core and gives it the connection log. Closed until told otherwise. */
export function createControlServer({ useAddress, resolve = resolveAll }: ControlOptions = {}): { server: Server; policy: () => EgressPolicy; record: (entry: ConnectionRecord) => void } {
  let policy = closedPolicy;
  let core: Socket | undefined;
  const waiting: string[] = [];
  const server = createServer((socket) => {
    core?.destroy();
    core = socket;
    for (const line of waiting.splice(0)) socket.write(line);
    onLines(socket, (value) => {
      const message = value as { policy?: EgressPolicy; address?: AddressSetting; turn?: number; lookup?: string };
      if (message.policy) {
        policy = message.policy;
        socket.write('{"applied":true}\n');
      }
      if (message.address) {
        let problem: string | undefined;
        try {
          if (!useAddress) throw new Error("The address of this server is set where the server is started.");
          useAddress(message.address);
        } catch (error) { problem = (error as Error).message; }
        socket.write(`${JSON.stringify({ addressed: problem === undefined, turn: message.turn, problem })}\n`);
      }
      if (message.lookup !== undefined) {
        const name = message.lookup;
        // Even asking for a name would tell the name server something.
        const found = policy.offline ? Promise.resolve([]) : resolve(name).catch(() => []);
        void found.then((addresses) => { if (!socket.destroyed) socket.write(`${JSON.stringify({ looked: { name, addresses } })}\n`); });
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

export type HelperControl = {
  apply: (policy: EgressPolicy) => Promise<void>;
  /** Resolves once the helper answers in this way, and says why when it cannot. Then the setting before stays. */
  useAddress: (setting: AddressSetting) => Promise<void>;
  /** The addresses the helper finds for a name. None after ten seconds. */
  lookup: (name: string) => Promise<string[]>;
  close: () => void;
};

/** Core side. Waits for the helper to appear, and gives it the policy and the address again whenever it comes back. */
export function connectControl(path: string, onRecord: (entry: ConnectionRecord) => void): Promise<HelperControl> {
  return new Promise((ready) => {
    let latest: EgressPolicy | undefined;
    let socket: Socket | undefined;
    let closed = false;
    let pending: (() => void)[] = [];
    const send = () => socket?.write(`${JSON.stringify({ policy: latest })}\n`);
    // Each setting has a number, so that a refusal reaches the one who asked for it.
    type Turn = { turn: number; address: AddressSetting };
    let turns = 0;
    let wanted: Turn | undefined;
    let accepted: Turn | undefined;
    let asked: (Turn & { done: () => void; fail: (reason: Error) => void })[] = [];
    const sendAddress = () => { if (wanted) socket?.write(`${JSON.stringify(wanted)}\n`); };
    const answered = (turn: number, problem: string | undefined) => {
      // Settings are whole. After a break only the newest is sent, and its answer is that of the earlier ones too.
      const settled = asked.filter((one) => one.turn <= turn);
      asked = asked.filter((one) => one.turn > turn);
      const own = settled.find((one) => one.turn === turn);
      if (problem === undefined) {
        if (own) accepted = { turn, address: own.address };
        settled.forEach((one) => one.done());
        return;
      }
      if (wanted?.turn === turn && accepted?.turn !== turn) { wanted = accepted; sendAddress(); }
      settled.forEach((one) => one.fail(new Error(problem)));
    };
    let looking: { name: string; found: (addresses: string[]) => void }[] = [];
    const open = () => {
      if (closed) return;
      const attempt = connect(path);
      attempt.once("connect", () => {
        socket = attempt;
        if (latest) send();
        sendAddress();
        ready(control);
      });
      onLines(attempt, (value) => {
        const message = value as { entry?: ConnectionRecord; applied?: boolean; addressed?: boolean; turn?: number; problem?: string; looked?: { name: string; addresses: string[] } };
        if (message.entry) onRecord(message.entry);
        if (message.applied) { const waiting = pending; pending = []; waiting.forEach((done) => done()); }
        if (message.addressed !== undefined) answered(message.turn ?? 0, message.addressed ? undefined : message.problem ?? "The address was refused.");
        const { looked } = message;
        if (looked) for (const one of looking.filter(({ name }) => name === looked.name)) one.found(looked.addresses);
      });
      attempt.once("close", () => { if (socket === attempt) socket = undefined; setTimeout(open, 250); });
    };
    const control: HelperControl = {
      // Policies are whole, so the newest one answers for every earlier call.
      apply: (policy) => new Promise((done) => { latest = policy; pending.push(done); send(); }),
      useAddress: (address) => new Promise((done, fail) => {
        wanted = { turn: ++turns, address };
        asked.push({ ...wanted, done, fail });
        sendAddress();
      }),
      lookup: (name) => new Promise((done) => {
        const one = { name, found: (addresses: string[]) => { clearTimeout(late); looking = looking.filter((other) => other !== one); done(addresses); } };
        const late = setTimeout(() => one.found([]), 10_000);
        looking.push(one);
        socket?.write(`${JSON.stringify({ lookup: name })}\n`);
      }),
      close: () => { closed = true; socket?.destroy(); },
    };
    open();
  });
}
