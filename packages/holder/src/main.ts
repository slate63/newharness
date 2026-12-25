/** The holder of a runner, as a process of its own that has no network. It is started by the image's entry point, beside the network helper, and ends when its input does. */
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { arch, type } from "node:os";
import { dirname, join } from "node:path";
import { Doors, programsReady } from "@newharness/core/workspace/door";
import { sandboxSource } from "@newharness/core/workspace/engines/sandbox";
import { installPackage, startProgram } from "@newharness/core/workspace/programs";
import { connectControl, createDialer, meetHelper } from "@newharness/nethelper";
import { type JoinText, readJoinText } from "@newharness/protocol/holder";
import { keyWords, makeIdentity } from "@newharness/protocol/holder-channel";
import { checkSandbox } from "@newharness/sandbox";
import { keyOf } from "./commands.ts";
import { MountedFolders } from "./folders.ts";
import { Holder } from "./holder.ts";
import { markOf, nextPairing, savePairing } from "./pairing.ts";
import { wayOutOf } from "./way-out.ts";

type HolderConfig = { runDir: string; folder: string; name: string; join?: string; version: string };
const config = JSON.parse(process.env.NH_HOLDER_CONFIG ?? "{}") as HolderConfig;
delete process.env.NH_HOLDER_CONFIG;
const log = (line: string) => console.log(line);
const refuse: (reason: string) => never = (reason) => { console.error(reason); process.exit(78); };

// Tried before anything else: without it there is nothing this computer could do for the server.
const sandbox = await checkSandbox();
if (!sandbox.available) refuse(`This computer cannot confine commands: ${sandbox.reason.replace(/\.$/, "")}.`);

const next = nextPairing(config.folder, config.join ? readJoinText(config.join) : undefined);
if (!next) refuse("This runner was not added to a server yet.");
const joinText: JoinText | undefined = "join" in next ? next.join : undefined;
const known = "known" in next ? next.known : undefined;
// Every server this computer is added to gets a key of its own, and sees nothing that was kept for another one.
const identity = known?.identity ?? makeIdentity();
const server = { key: known?.server ?? joinText?.key ?? "", address: known?.address ?? joinText?.address ?? "" };
const places = join(config.folder, "servers");
const own = keyOf(identity.key);
const dataDir = join(places, own);

// What whoever runs this computer mounted for work in the folders themselves. Only the person who added the runner gets them.
const folders = new MountedFolders({ root: "/folders", file: join(config.folder, "folders.json"), own: [dirname(config.folder), config.runDir], log });
folders.look();

const reported: { holder?: Holder } = {};
const control = await connectControl(join(config.runDir, "control.sock"), (entry) => {
  // The server knows when this computer could not reach it.
  if (entry.purpose !== "server" || entry.allowed && entry.bytesDown > 0) reported.holder?.logConnection(entry);
});
const holder = new Holder({
  wire: () => meetHelper(join(config.runDir, "holder.sock")), kind: "runner", identity, server, folders: () => folders.list(), dataDir, log,
  engine: sandboxSource(() => sandbox), programs: { start: startProgram, install: installPackage }, abilities: ["commands", "programs"], doors: programsReady ? new Doors(join(config.runDir, "doors")) : undefined, platform: `${type()} ${arch()}`, appVersion: config.version,
  wayOut: wayOutOf({ folder: join(config.runDir, "egress"), dial: createDialer(join(config.runDir, "egress.sock")), control, refused: (entry) => reported.holder?.logConnection(entry) }),
  joining: joinText && {
    code: joinText.code, name: config.name,
    joined: ({ deviceId }) => {
      savePairing(config.folder, { identity, server: server.key, address: server.address, deviceId, joinedWith: markOf(joinText) });
      // What is left from the server before. Nobody can ask for it any more.
      for (const name of readdirSync(places)) if (name !== own) rmSync(join(places, name), { recursive: true, force: true });
      log(`The words of this runner are: ${keyWords(identity.key)}. The same words stand in Settings, Computers.`);
    },
  },
});
reported.holder = holder;

/** Docker asks how old this file is. */
const healthy = join(config.runDir, "holder-ok");
rmSync(healthy, { force: true });
const beat = () => { if (holder.connected) writeFileSync(healthy, ""); };
setInterval(beat, 5000);
/** A folder can come or go while this runs, when what is mounted holds several. */
setInterval(() => { if (folders.look()) holder.foldersChanged(); }, 5000);

let leaving = false;
const leave = () => {
  if (leaving) return;
  leaving = true;
  setTimeout(() => process.exit(1), 5000).unref();
  void holder.close().then(() => setTimeout(() => process.exit(0), 200));
};
process.stdin.on("end", leave).resume();
process.on("SIGTERM", leave);
process.on("SIGINT", leave);

// After a refusal it stays, so that Docker does not start it again and again with a join text that is used up.
if (await holder.run() === "refused") log("Nothing more is tried until this runner is started again.");
