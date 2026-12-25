/* oxlint-disable typescript/no-explicit-any */
/** TEMPORARY. Folders of a runner in real containers. */
import { addRunner, devices, end, inNewFolder, invite, isOnline, loadProfile, logs, must, note, onRunner, person, result, run, say, send, sh, startServer, until, view, withProfile, type TestClient } from "./lib.ts";
void addRunner;
const top = "/tmp/quokkaplace";
must(`mkdir -p ${top}/{project,papers,only,hold/inner} ${top}/project/.vscode && cd ${top} && printf 'one\\ntwo\\n' > project/a.txt && printf 'KEY=pear\\n' > project/.env && echo own > project/.vscode/settings.json && echo paper > papers/p.txt && echo look > only/o.txt && echo x > file.txt && cd project && git init -q . && rm -rf .git/hooks`);
let ada = await startServer(); const { command } = await ada.confirmed("devices.pair", { kind: "runner" }) as any; loadProfile();
const mounts = `-e NH_USER="$(id -u):$(id -g)" -v ${top}/project:/folders/project -v ${top}/papers:/folders/papers -v ${top}/only:/folders/only:ro -v ${top}/file.txt:/folders/file.txt -v newharness-runner:/folders/itself`;
const withFolders = (text: string) => withProfile(text).replace("docker run -d", `docker run -d ${mounts}`);
const started = inNewFolder(withFolders(command)); say(started.ok, "the command with folders starts", started.output);
const desk = await isOnline(ada); note("log", logs("newharness-runner").split("\n").filter((l) => /folder/i.test(l)));
const held = async (c: TestClient) => (await c.call("workspaces.list", {}) as any[]).filter((w) => w.kind === "held");
const list = await until("the folders", async () => { const l = await held(ada); return l.length ? l : undefined; }, 20_000, () => logs("newharness-runner"));
say(list.map((w) => `${w.name} ${w.held.mode} ${w.held.state}`).sort().join() === "only plan online,papers auto-run online,project auto-run online", "two folders and one only for reading, no file, and not the runner's own data", list);
say(/The folder itself is not offered: it holds the runner's own data/.test(logs("newharness-runner")), "the log says why", logs("newharness-runner"));
const of = (name: string) => list.find((w) => w.name === name); const project = of("project");
const talk = async (id: string, mode = "auto-run") => (await ada.confirmed("conversations.create", { kind: "agent", workspaceId: id, mode } as any)).id as string;
const c = await talk(project.id); const disk = (path: string) => sh(`cat ${top}/${path}`).output;
const all: unknown[] = [list]; const keep = <T>(v: T): T => { all.push(v); return v; };
const does = async (name: string, args: object, id = c) => { await send(ada, id, name, args); return keep(await result(ada, id)); };

let r = await does("read", { path: "a.txt" }); say(r.ok && r.text.includes("two"), "read", r);
r = await does("edit", { path: "a.txt", old_text: "two", new_text: "three" }); say(r.ok && disk("project/a.txt") === "one\nthree\n", "edit, in the real file", [r, disk("project/a.txt")]);
r = keep(await run(ada, c, "npm --version")); say(r.ok && /^\d+\.\d+\.\d+/.test(r.text.trim()) && r.detail.on === desk.name && r.detail.engine === "sandbox", "npm --version on the runner", r);
r = keep(await run(ada, c, "echo by-command > made.txt; echo four >> a.txt; pwd")); say(disk("project/made.txt") === "by-command\n" && disk("project/a.txt") === "one\nthree\nfour\n", "a command changes the real files", r);
const overview = async () => keep(await ada.call("changes.overview" as any, { conversationId: c } as any) as any);
let o = await overview(); say(!o.changes.some((e: any) => e.path === "made.txt"), "what the command made is not listed", o);
const back = await ada.call("changes.revert", { conversationId: c, path: "a.txt" }).then(() => "done", (e: Error) => e.message); say(back !== "done" && /changed/.test(back) && disk("project/a.txt") === "one\nthree\nfour\n", `a file that a command changed afterwards is not put back: ${back}`);
r = await does("write", { path: "b.txt", content: "new\n" }); say(disk("project/b.txt") === "new\n", "write", r);
r = await does("read", { path: "papers.txt" }); await does("edit", { path: "b.txt", old_text: "new", new_text: "newer" });
const undoing = ada.call("changes.revert", { conversationId: c, path: "b.txt" }); const really = await until("a card, because it deletes a file", async () => (await view(ada, c)).pending.find((q: any) => q.kind === "device"), 20_000, () => view(ada, c)); keep(really); note("asked", really.asking); say(sh(`test -e ${top}/project/b.txt`).ok, "nothing goes before the answer"); await ada.call("conversations.answer", { id: c, requestId: really.id, answer: { kind: "device", allow: true } } as any); await undoing; say(!sh(`test -e ${top}/project/b.txt`).ok, "undo takes the written file away again");
must(`printf 'p\\n' > ${top}/project/c.txt`); await does("read", { path: "c.txt" }); await does("edit", { path: "c.txt", old_text: "p", new_text: "q" }); say(disk("project/c.txt") === "q\n", "another edit"); await ada.call("changes.revert", { conversationId: c, path: "c.txt" }); say(disk("project/c.txt") === "p\n", "undo gives the old text back");

// A command stays in its folder.
r = keep(await run(ada, c, "ls -A /; ls -A /folders /data 2>&1; cat /folders/papers/p.txt /data/runner/identity.json 2>&1; echo x > ../out.txt; ln -s /folders/papers way; cat way/p.txt; echo y > way/y.txt; ls -A /workspace/.."));
say(!/paper\n/.test(r.text) && !r.text.includes("private") && sh(`ls -A ${top}/papers`).out === "p.txt" && !/^folders$/m.test(r.text) && (sh(`ls -A ${top}`).out.split("\n").sort().join() === "file.txt,hold,only,papers,project"), "a command sees and writes no other folder", r); note("", r.text);
r = await does("read", { path: "way/p.txt" }); say(!r.ok, "nor does a file tool through the link it made", r); must(`rm ${top}/project/way`);
r = keep(await run(ada, c, "curl -sS -m 5 https://example.com | head -c 50; echo code $?")); say(!/doctype/i.test(r.text), "it reaches no host", r);

// Protected names.
r = keep(await run(ada, c, "echo changed > .vscode/settings.json; echo evil > .envrc; mkdir -p .git/hooks && echo evil > .git/hooks/pre-commit; echo evil > .git/commondir; rm -rf .vscode; true"));
say(disk("project/.vscode/settings.json") === "own\n" && disk("project/.envrc.set-aside") === "evil\n" && disk("project/.git/hooks.set-aside/pre-commit") === "evil\n" && !sh(`ls ${top}/project/.envrc ${top}/project/.git/hooks ${top}/project/.git/commondir`).out && /Set aside because the name is protected: .*\.envrc is now \.envrc\.set-aside/.test(r.text), "protected files stay, new ones are set aside and named", [r, sh(`ls -A ${top}/project ${top}/project/.git`).output]); note("", r.text);
await send(ada, c, "run", { command: "sleep 3; echo again > .envrc; echo ended", background: true }); r = keep(await result(ada, c));
await until("the one in the background has ended and was set aside", () => disk("project/.envrc.set-aside-2") === "again\n" && !sh(`test -e ${top}/project/.envrc`).ok, 30_000, () => sh(`ls -A ${top}/project`).out); say(true, "the same for a command in the background");
await send(ada, c, "read", { path: ".env" }); const card = await until("a card for the file with secrets", async () => (await view(ada, c)).pending.find((p: any) => p.kind === "device"), 20_000, () => view(ada, c)); keep(card); say(card.asking?.answerable === true, "a file with secrets is asked about in the browser", card);
await ada.call("conversations.answer", { id: c, requestId: card.id, answer: { kind: "device", allow: false } } as any); r = keep(await result(ada, c)); say(!r.ok && !r.text.includes("pear"), "and not read after a no", r);

// Only for reading, and Ask.
const p = await talk(of("only").id); r = await does("write", { path: "n.txt", content: "n" }, p); say(!r.ok && sh(`ls -A ${top}/only`).out === "o.txt", "a folder only for reading is not changed", r);
await send(ada, p, "run", { command: "echo n > n.txt" }); r = keep(await result(ada, p)); say(!r.ok && sh(`ls -A ${top}/only`).out === "o.txt", "nor by a command", r);

// Nobody else.
const bob = await invite(ada, "bob"); await ada.call("devices.update" as any, { id: desk.id, shared: true } as any).catch(() => ada.confirmed("devices.update" as any, { id: desk.id, shared: true } as any));
say((await devices(bob)).some((d) => d.id === desk.id), "the runner is open to everyone"); const refused = async (who: TestClient, work: Promise<unknown>) => { void who; return work.then(() => false, () => true); };
const sees = async (who: TestClient, name: string) => { say((await held(who)).length === 0 && !JSON.stringify([await who.call("workspaces.list", {}), await devices(who), who.events]).includes("papers"), `${name} sees no folder`); say(await refused(who, who.call("workspaces.files", { id: project.id, path: "" })) && await refused(who, who.call("workspaces.file", { id: project.id, path: "a.txt" })) && await refused(who, who.confirmed("conversations.create", { kind: "agent", workspaceId: project.id, mode: "auto-run" } as any)), `${name} reaches none by its id`); };
await sees(bob, "another person");
const { code } = await ada.confirmed("users.invite", { role: "administrator" } as any); const cy = person(); await cy.signIn("invitation", { code, username: "cy", password: cy.password }); await cy.connect(); await sees(cy, "another administrator");

// The same after a new container.
must("docker rm -f newharness-runner"); await isOnline(ada, false); const update = command.replace(/ -e NH_JOIN=\S+/, ""); say(inNewFolder(withFolders(update)).ok, "a new container"); await isOnline(ada);
const same = await until("the folders are back", async () => { const l = await held(ada); return l.every((w) => w.held.state === "online") ? l : undefined; }, 20_000, () => held(ada)); say(same.map((w) => w.id).sort().join() === list.map((w) => w.id).sort().join(), "the folders have the same ids", same);
r = await does("read", { path: "a.txt" }); say(r.ok, "and the conversation goes on", r);
// One is not mounted any more.
must("docker rm -f newharness-runner"); await isOnline(ada, false); say(inNewFolder(withFolders(update).replace(` -v ${top}/project:/folders/project`, "")).ok, "without one of them"); await isOnline(ada);
const gone = await until("it is gone", async () => (await held(ada)).find((w) => w.id === project.id && w.held.state === "gone"), 20_000, () => held(ada)); keep(gone); const before = sh(`cd ${top}/project && find . -type f | sort | xargs md5sum`).out;
const no = await send(ada, c, "write", { path: "z.txt", content: "z" }).then(() => "sent", (e: Error) => e.message); say(/no longer linked/.test(no) && sh(`cd ${top}/project && find . -type f | sort | xargs md5sum`).out === before && !sh(`test -e ${top}/project/z.txt`).ok, `nothing is written: ${no}`); say((await ada.call("workspaces.list", {}) as any[]).every((w) => w.id !== project.id || w.kind === "held"), "no copy takes its place");

const told = JSON.stringify([all, ada.events, await held(ada), await devices(ada), await view(ada, c)]); say(!told.includes("quokkaplace") && !told.includes('"/folders'), "nothing the server knows names the place on the machine");
const server = sh("docker exec -u 0 newharness sh -c 'grep -rl quokkaplace /data /database /workspaces 2>/dev/null'").out; say(server === "", "nor does anything it keeps", server); say(!logs("newharness").includes("quokkaplace"), "nor its log"); say(onRunner("cat /data/runner/folders.json").includes('"project"'), "the ids lie with the runner");
end(0);
