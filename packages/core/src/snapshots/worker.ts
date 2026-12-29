/** Runs in its own thread, which is ended from outside. Every step on the disk leaves either the old or the new, so it can end anywhere. */
import { once } from "node:events";
import { type MessagePort, parentPort, workerData } from "node:worker_threads";
import { UserError } from "../errors.ts";
import { States } from "./states.ts";
import type { StateAsk, StateMessage } from "./workspace.ts";

const port = parentPort as MessagePort;
const send = (message: StateMessage) => port.postMessage(message);
const { place, ask } = workerData as { place: ConstructorParameters<typeof States>[0]; ask: StateAsk };

let said = Date.now();
const states = new States(place, {
  alive() { if (Date.now() - said > 1000) { said = Date.now(); send({ alive: true }); } },
  async room(bytes) { const answer = once(port, "message"); send({ room: bytes }); await answer; },
});
const work = () => {
  switch (ask.do) {
    case "take": return states.take(ask.git, ask.also);
    case "changes": return states.changes(ask.from, ask.to);
    case "ignored": return states.ignored(ask.most);
    case "names": return states.names(ask.most);
    case "restore": return states.restore(ask.snapshot);
    case "restoreFile": return states.restoreFile(ask.snapshot, ask.path);
  }
};
try { send({ done: await work() }); } catch (error) {
  if (!(error instanceof UserError)) throw error;
  send({ wrong: { code: error.code, message: error.message } });
}
