import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { UploadedWorkspace } from "../../packages/protocol/src/index.ts";
import { tar, tarHeader } from "../fixtures/archives.ts";
import type { TestClient } from "../fixtures/client.ts";
import { startTestServer, type TestServer } from "../fixtures/server.ts";

let server: TestServer;
let ada: TestClient;
const limit = 20_000_000;
beforeAll(async () => {
  server = await startTestServer();
  ada = await server.administrator();
  const { limits } = await ada.call("server.settings", {});
  await ada.confirmed("server.updateSettings", { limits: { ...limits, workspaceBytes: limit } });
}, 60_000);
afterAll(() => server.stop());

const packed = (bytes: Buffer, by: "lzma" | "bz2") => spawnSync("python3", ["-I", "-c", `import ${by}, sys; sys.stdout.buffer.write(${by}.compress(sys.stdin.buffer.read()))`], { input: bytes, maxBuffer: 1e9 }).stdout;
const upload = async (name: string, bytes: Buffer) => {
  const { status, body } = await ada.http("POST", `/api/workspace?name=${name}`, bytes);
  return { status, body: JSON.parse(body) as UploadedWorkspace & { problem: string } };
};
const person = () => server.core.services.spaces.get(server.core.services.accounts.users()[0]?.id as string);
/** What there is of uploads, finished or not. */
const left = () => {
  const place = join(server.dir, "workspaces", person().id);
  return [...(existsSync(place) ? readdirSync(place) : []), ...readdirSync(join(person().folder, "tmp")).filter((name) => name.startsWith("upload-"))];
};
async function refused(name: string, bytes: Buffer, problem: string) {
  const before = left();
  expect(await upload(name, bytes)).toEqual({ status: 400, body: { problem } });
  expect(left()).toEqual(before);
}
const larger = "Unpacked, that is larger than a workspace may be (0.0 GB).";

it.each([["tar.xz", "lzma"], ["tar.bz2", "bz2"]] as const)("a .%s becomes a workspace, and one that unpacks to more than a workspace leaves nothing", async (ending, by) => {
  const { status, body } = await upload(`garden.${ending}`, packed(tar({ name: "garden/a.txt", content: "tulip" }, { name: "garden/run", content: "x", mode: 0o755 }), by));
  expect({ status, body }).toMatchObject({ status: 200, body: { name: "garden", bytes: 6, leftOut: 0 } });
  expect(readFileSync(join(server.dir, "workspaces", person().id, body.id, "a.txt"), "utf8")).toBe("tulip");
  await refused(`bomb.${ending}`, packed(tar({ name: "a", content: Buffer.alloc(limit * 10) }), by), larger);
  // The names are checked in the same way, and the content that is said to come never does.
  await refused(`out.${ending}`, packed(tar({ name: "../../x", content: "x" }), by), "This archive holds a file that would land outside the workspace (../../x), so nothing was unpacked.");
  await refused(`half.${ending}`, packed(tarHeader({ name: "a", size: 5000 }), by), "The archive could not be unpacked: it is damaged or not complete.");
  await refused(`cut.${ending}`, packed(tar({ name: "a", content: "a" }), by).subarray(0, 50), "The archive could not be unpacked: it is damaged or not complete.");
}, 60_000);
