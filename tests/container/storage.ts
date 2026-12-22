/**
 * Folders of the administrator's own, folders on a NAS over NFS, and folders on a NAS that keeps access lists of its own.
 * Usage: node tests/container/storage.ts <NFS server as the Docker host sees it> <exported path> <uid:gid that owns the files there>
 * With "lists" in place of the NFS server only the last is tested. It needs bindfs on the Docker host.
 * The exported path must be on the Docker host itself, so that the test can look at it and clear it.
 */
import { spawnSync } from "node:child_process";
import { TestClient } from "../fixtures/client.ts";
import { FakeModel } from "../fixtures/fake-model.ts";
import { Stack } from "./stack.ts";

const [server = "127.0.0.1", path = "/srv/nas/newharness", owner = "1026:100"] = process.argv.slice(2);
let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { console.log(`${ok ? "pass" : "FAIL"}  ${name}${detail ? `  [${detail.replace(/\s+/g, " ").slice(-400)}]` : ""}`); if (!ok) failures++; };
/** On the Docker host, whichever machine that is. */
const host = (script: string) => { const { status, stdout, stderr } = spawnSync("docker", ["run", "--rm", "--user", "0", "--privileged", "--pid", "host", "--entrypoint", "nsenter", "newharness-server", "-t", "1", "-m", "-n", "sh", "-c", script], { encoding: "utf8" }); return { ok: status === 0, output: `${stdout}${stderr}`.trim() }; };
const model = new FakeModel();
const backend = await model.listen(0, "0.0.0.0");
const common = { NH_MODEL_ADDRESS: `http://host.docker.internal:${(backend.address() as { port: number }).port}`, NH_USER: owner };

async function tryOut(name: string, stack: Stack, where: string): Promise<void> {
  stack.up();
  await stack.ready();
  const ada = new TestClient(stack.port);
  await ada.signIn("setup", { code: stack.setupCode(), username: "ada", password: ada.password });
  await ada.connect();
  const workspace = await ada.call("workspaces.create", { name: "w", kind: "scratch" });
  const { id } = await ada.call("conversations.create", { kind: "agent", workspaceId: workspace.id, mode: "accept-edits" });
  await ada.confirmed("conversations.update", { id, mode: "auto-run" });
  model.script = (request) => (request.messages.at(-1)?.role === "tool" ? { text: "Done." } : { calls: [{ name: "run", args: { command: "echo hello > made.txt && ln -s made.txt link && git init -q . && git add -A && git -c user.name=a -c user.email=a@b commit -qm x && git log --oneline | wc -l && cat link" } }] });
  const view = await ada.say(id, "make it");
  const ran = view.events.findLast((event) => event.kind === "tool")?.body as { text?: string } | undefined;
  check(`${name}: a sandboxed command works in a workspace, git included`, /1\s+hello/.test(ran?.text ?? ""), ran?.text);
  model.script = (request) => (request.messages.at(-1)?.role === "tool" ? { text: "ok" } : { calls: [{ name: "write", args: { path: "made.txt", content: "changed\n" } }] });
  const before = (await ada.say(id, "change it")).events.findLast((event) => event.kind === "user")?.id as string;
  await ada.call("changes.rewind", { conversationId: id, eventId: before, what: "files" });
  check(`${name}: going back to a snapshot works`, (await ada.call("workspaces.file", { id: workspace.id, path: "made.txt" })).text === "hello\n");
  const files = host(`find ${where} -name made.txt -exec stat -c '%u:%g' {} \\;`);
  check(`${name}: the files are where they should be, and belong to the right user`, files.output === owner, files.output);
  ada.close();
  stack.compose("down");
  stack.up();
  await stack.ready();
  const again = new TestClient(stack.port);
  const state = await again.signIn("signin", { username: "ada", password: ada.password });
  await again.connect();
  check(`${name}: everything is there after new containers`, state.state === "signed-in" && (await again.call("conversations.open", { id })).events.length > 3 && (await again.call("workspaces.file", { id: workspace.id, path: "made.txt" })).text === "hello\n");
  again.close();
}

// A folder that shows everyone may do everything, whatever is set, as NAS systems with access lists of their own do
const lists = "/var/tmp/nh-lists-test";
const listed = `umount ${lists}/shown 2>/dev/null; rm -rf ${lists}`;
const [uid, gid] = owner.split(":");
const mounted = host(`${listed}; mkdir -p ${lists}/kept ${lists}/shown && chown ${owner} ${lists}/kept && systemd-run -q --collect bindfs -f --chmod-ignore --chown-ignore -p a=rwX,ugo+x -u ${uid} -g ${gid} --create-for-user=${uid} --create-for-group=${gid} -o allow_other ${lists}/kept ${lists}/shown && sleep 1 && mountpoint -q ${lists}/shown && cd ${lists}/shown && mkdir data database models workspaces && chmod 700 database && stat -c %a database`);
check("access lists: the folder ignores what is set, or this proves nothing", mounted.output === "777", mounted.output);
const shown = new Stack("nhlists", 8118, { ...common, NH_DATA_FOLDER: `${lists}/shown/data`, NH_DATABASE_FOLDER: `${lists}/shown/database`, NH_MODELS_FOLDER: `${lists}/shown/models`, NH_WORKSPACES_FOLDER: `${lists}/shown/workspaces` });
shown.remove();
await tryOut("access lists", shown, `${lists}/shown`);
check("access lists: the log says that the storage decides who can open the database", /decides itself who can open files/.test(shown.compose("logs", "server")));
shown.compose("kill", "server");
shown.up();
await shown.ready();
check("access lists: the database comes back after a sudden stop", /Database: ready/.test(shown.compose("logs", "server")));
shown.remove();
host(listed);
if (server === "lists") { backend.closeAllConnections(); backend.close(); process.exit(failures ? 1 : 0); }

// The ready-made file: files on the NAS, the database in a volume here
host(`rm -rf ${path}/* && mkdir -p ${path}/data ${path}/workspaces ${path}/models && chown -R ${owner} ${path}`);
const nas = new Stack("nhnas", 8115, { ...common, NH_NFS_SERVER: server, NH_NFS_PATH: path }, ["compose.nfs.yaml"]);
nas.remove();
await tryOut("NFS", nas, path);
check("NFS: it really is network storage", /nfs/.test(nas.exec("server", "stat -f -c %T /data /workspaces /models").output) && !/nfs/.test(nas.exec("server", "stat -f -c %T /database").output));
nas.remove();

// Folders of one's own on the host; here the database is on the NAS as well
const own = "/var/tmp/nh-storage-test";
host(`umount ${own}/database 2>/dev/null; rm -rf ${own} ${path}/*; mkdir -p ${own}/data ${own}/workspaces ${own}/models ${own}/database ${path}/database && chown -R ${owner} ${own} ${path} && mount -t nfs4 -o hard ${server}:${path}/database ${own}/database`);
const folders = { ...common, NH_DATA_FOLDER: `${own}/data`, NH_WORKSPACES_FOLDER: `${own}/workspaces`, NH_MODELS_FOLDER: `${own}/models`, NH_DATABASE_FOLDER: `${own}/database` };
const bound = new Stack("nhbound", 8116, folders);
bound.remove();
await tryOut("own folders", bound, own);
check("own folders: the database is on network storage, owned by that user", /nfs/.test(bound.exec("server", "stat -f -c %T /database").output) && host(`stat -c '%u:%g' ${path}/database/postgres`).output === owner);
bound.remove();

const wrong = new Stack("nhwrong", 8117, { ...folders, NH_USER: "4321:4321" });
wrong.remove();
wrong.up();
await new Promise((done) => { setTimeout(done, 5000); });
const said = wrong.compose("logs", "server");
check("a folder that cannot be written is said plainly", /\/data cannot be written by user 4321:4321/.test(said), said);
wrong.remove();
host(`umount ${own}/database; rm -rf ${own} ${path}/*`);
backend.closeAllConnections();
backend.close();
process.exit(failures ? 1 : 0);
