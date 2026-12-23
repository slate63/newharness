/**
 * Offers folders of the machine as an administrator does, on a server that has no account yet. It needs nothing but Node.js, so
 * readme-commands.sh hands it to the one inside the container:
 *
 *   docker exec -i -e SETUP_CODE=<code> newharness node --input-type=module-typescript < tests/container/offered-folders.ts
 *
 * Below /offered it expects `papers`, which the server may change; `old`, the same folder mounted for reading only; `data`, the server's own
 * data mounted a second time; `all`, a folder that holds the data; and `nowhere`, which Docker made because its path did not exist.
 */
const server = `localhost:${process.env.NH_PORT ?? 8080}`;
const origin = `http://${server}`;
const password = "correct horse battery";
type Answer = { id?: number; hello?: unknown; result?: unknown; error?: { code: string; message: string } };
type Folder = { name: string; state: string; empty: boolean };

let failures = 0;
const check = (name: string, ok: boolean, found: unknown): void => { console.log(`${ok ? "pass" : "FAIL"}  ${name}${ok ? "" : `  [${JSON.stringify(found)}]`}`); if (!ok) failures++; };

const signedIn = await fetch(`${origin}/api/setup`, { method: "POST", headers: { origin, "x-nh-request": "1" }, body: JSON.stringify({ code: process.env.SETUP_CODE, username: "ada", password }) });
const cookie = signedIn.headers.getSetCookie()[0]?.split(";")[0];
if (!cookie) throw new Error(`No account could be made: ${await signedIn.text()}`);
// The one in Node.js takes headers, which that of a browser does not.
const NodeSocket = WebSocket as unknown as new (address: string, options: { headers: Record<string, string> }) => WebSocket;
const socket = new NodeSocket(`ws://${server}/api/protocol`, { headers: { cookie, origin } });
const waiting = new Map<number, (answer: Answer) => void>();
await new Promise<void>((resolve, reject) => {
  socket.addEventListener("close", () => reject(new Error("The server closed the connection.")));
  socket.addEventListener("message", ({ data }) => {
    const answer = JSON.parse(String(data)) as Answer;
    if (answer.hello) resolve();
    const heard = answer.id === undefined ? undefined : waiting.get(answer.id);
    if (typeof heard === "function") heard(answer);
  });
});
let next = 1;
const ask = (method: string, params: object = {}): Promise<Answer> => new Promise((resolve) => {
  const id = next++;
  waiting.set(id, resolve);
  socket.send(JSON.stringify({ id, method, params, confirm: { password } }));
});
const { user } = (await ask("server.info")).result as { user: { id: string } };
const offer = (name: string, writable: boolean) => ask("folders.save", { name, writable, people: [user.id] });

const { key } = (await ask("apiKeys.create", { name: "test", access: "change" })).result as { key: string };
const byKey = await fetch(`${origin}/api/v1/folders.list`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: "{}" });
check("the list of folders is refused to a key, also to that of an administrator", byKey.status === 403, [byKey.status, await byKey.text()]);

const list = (await ask("folders.list")).result as { place: string; folders: Folder[] };
check("every folder that was mounted is listed", list.place === "/offered" && list.folders.map(({ name }) => name).join() === "all,data,nowhere,old,papers", list);
check("a path that did not exist is an empty folder", list.folders.find(({ name }) => name === "nowhere")?.empty === true, list);

for (const name of ["data", "all"]) for (const writable of [true, false]) {
  const { error } = await offer(name, writable);
  check(`the server's own data cannot be offered as ${name}, ${writable ? "for changing" : "for reading"}`, error?.message === "This folder holds the server's own data, or lies in it. Mount another one.", error);
}
for (const name of ["old", "nowhere"]) {
  const { error } = await offer(name, true);
  check(`${name} cannot be offered for changing`, error?.message === "The server may not write here. Check the folder's rights.", error);
  const saved = await offer(name, false);
  check(`${name} can be offered for reading`, (saved.result as Folder | undefined)?.state === "ready", saved);
}
const papers = await offer("papers", true);
check("papers can be offered for changing", (papers.result as Folder | undefined)?.state === "ready", papers);
const made = await ask("workspaces.create", { name: "papers", kind: "offered", offered: "papers" });
const letter = await ask("workspaces.file", { id: (made.result as { id: string } | undefined)?.id ?? "", path: "letter.md" });
check("a file in it can be read", (letter.result as { text: string } | undefined)?.text === "Dear Bob\n", [made, letter]);
process.exit(failures ? 1 : 0);
