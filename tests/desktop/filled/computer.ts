// TEMPORARY: stands where the real connection of this computer will be, to show what the bridge does once something can be linked.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Computer, type ComputerState, Refusal } from "../../../apps/desktop/src/computer.ts";
import { askConnect, askFolder, showFolders } from "../../../apps/desktop/src/windows/open.ts";

const folder = join(mkdtempSync(join(tmpdir(), "nh-secret-place-")), "project-a");
mkdirSync(folder);
writeFileSync(join(folder, "a.txt"), "one\n");
const workspaceId = process.env.NH_WORKSPACE ?? "workspace-of-a";
const did = { linked: [] as unknown[], connected: [] as unknown[], calls: [] as string[], folder };
Object.assign(globalThis, { did });
const folders: (ComputerState["folders"][number] & { path: string })[] = process.env.NH_WORKSPACE ? [{ id: workspaceId, name: "Papers", path: folder }] : [];

export { Refusal };
export const computer: Computer = {
  isWorking: () => (globalThis as { works?: boolean }).works === true,
  onChange: (listener) => { Object.assign(globalThis, { computerChanged: listener }); },
  state: () => { did.calls.push("state"); return { connected: process.env.NH_CONNECTED !== "no", folders, secret: folder } as ComputerState; },
  openFolders: () => { did.calls.push("openFolders"); showFolders(folders.map(({ id, name, path }) => ({ id, name, path, mode: "ask", now: "ready", canPutBackAll: false, canPutBackTurn: false, calls: [] })), () => undefined); },
  chooseFolder: async () => {
    did.calls.push("chooseFolder");
    const choice = await askFolder(folder);
    if (!choice) return undefined;
    did.linked.push(choice);
    folders.push({ id: workspaceId, name: choice.name, path: folder });
    return { workspaceId, path: folder } as { workspaceId: string };
  },
  connect: async (text) => {
    did.calls.push(`connect ${text}`);
    const yes = await askConnect({ server: "http://192.0.2.10:8080", account: "ada", words: "river lamp seven paper cloud north" });
    if (yes) did.connected.push(text);
    return yes;
  },
  fileInLinkedFolder: async (asked, path) => {
    did.calls.push(`file ${asked} ${path}`);
    if (path === "boom") throw new Error(`ENOENT: no such file, open '${folder}/boom'`);
    return asked === workspaceId && path === "a.txt" ? join(folder, path) : undefined;
  },
};
