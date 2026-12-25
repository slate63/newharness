/* oxlint-disable typescript/no-explicit-any */
/** TEMPORARY. Commands that wait for a runner that is away, "Run here", and a connection that breaks. */
import { addRunner, copies, end, isOnline, must, note, result, run, say, send, sleep, startServer, until, view, waits, workspace } from "./lib.ts";
const ada = await startServer();
const desk = await addRunner(ada);
const w = await workspace(ada, desk.id), other = await workspace(ada, desk.id);
let r = await run(ada, w.conversation, "echo one > one.txt; npm --version"); say(r.ok && r.detail.on === desk.name, "a command runs on the runner", r);
await run(ada, other.conversation, "true"); say(copies() === 2, "two workspaces have a copy there", copies());

must("docker stop newharness-runner"); await isOnline(ada, false);
await send(ada, w.conversation, "run", { command: "npm --version > version.txt; cat one.txt" });
let card = await waits(ada, w.conversation); note("the card:", card); say(card.here === "built-in" && card.device.name === desk.name, "a command waits while the runner is away");
await sleep(6000); const still = await view(ada, w.conversation); say(still.pending.length === 1 && still.pending[0].id === card.id && still.conversation.activity !== "idle" && still.events.at(-1).kind !== "tool", "the same card goes on waiting, and the step has not ended", still.events.slice(-2)); say(/does not exist/.test(await w.file("version.txt")), "and nothing ran on the server");
let from = Date.now(); must("docker start newharness-runner"); r = await result(ada, w.conversation); say(r.ok && r.text.trim() === "one" && r.detail.on === desk.name && /^\d+\./.test(await w.file("version.txt")), `it goes on by itself once the runner is back (${Date.now() - from} ms after docker start)`, r);
say((await w.chosen()) === desk.id, "nothing was moved");

// Without a goodbye.
must("docker network disconnect bridge newharness-runner"); from = Date.now(); await isOnline(ada, false); note(`a cut connection counts as away after ${Date.now() - from} ms`);
await send(ada, w.conversation, "run", { command: "cat one.txt; npm --version" }); await waits(ada, w.conversation); say(true, "a command waits after the network broke too");
must("docker network connect bridge newharness-runner"); r = await result(ada, w.conversation); say(r.ok && r.text.startsWith("one") && r.detail.on === desk.name, "and goes on by itself", r);

// It breaks while a command runs.
await send(ada, w.conversation, "run", { command: "sleep 45; echo late > late.txt" }); await sleep(4000);
must("docker network disconnect bridge newharness-runner"); r = await result(ada, w.conversation); note("the model is told:", r.text); say(/The connection to .* was lost while this ran, so its result is unknown/.test(r.text), "a connection that breaks during a command is said", r);
await sleep(12_000); must("docker network connect bridge newharness-runner"); await isOnline(ada);
r = await run(ada, w.conversation, "cat late.txt"); note("the next result:", r.text); say(/The command from before has ended on .* with exit code 0\. Its changes were taken\./.test(r.text) && /late$/.test(r.text.trim()) && (await w.file("late.txt")) === "late\n", "what it did is taken once the runner is back, and said", r);

// "Run here".
must("docker stop newharness-runner"); await isOnline(ada, false);
await send(ada, w.conversation, "run", { command: "cat one.txt; echo here > here.txt" }); card = await waits(ada, w.conversation);
await ada.call("conversations.answer", { id: w.conversation, requestId: card.id, answer: { kind: "device", here: true } });
r = await result(ada, w.conversation); say(r.ok && r.detail.engine === "built-in" && r.text.trim() === "one" && (await w.file("here.txt")) === "here\n", "Run here carries out the command on the server", r);
say((await w.chosen()) === null && (await other.chosen()) === desk.id, "and moves this workspace only");
note("the conversation was told:", (await view(ada, w.conversation)).events.filter((e: any) => e.kind === "notice").map((e: any) => e.body.text));
await send(ada, other.conversation, "run", { command: "echo x" }); card = await waits(ada, other.conversation); await ada.call("conversations.answer", { id: other.conversation, requestId: card.id, answer: { kind: "device", here: false } }); r = await result(ada, other.conversation); say(!r.ok && /is not connected, so this command did not run/.test(r.text), "Do not run it tells the model", r);
must("docker start newharness-runner"); await isOnline(ada); await until("one copy", () => copies() === 1, 20_000, copies); say(true, "the old copy is deleted when the runner is back, and the other stays");
r = await run(ada, w.conversation, "npm --version"); say(!r.ok && r.detail.engine === "built-in", "commands stay here although the runner is back", r);
end(0);
