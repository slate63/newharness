import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { GitRunner } from "../../../packages/core/src/workspace/git/built-in.ts";
import type { TestClient } from "../../fixtures/client.ts";
import { Repository } from "../../fixtures/git-cases.ts";
import { startTestServer, type TestServer } from "../../fixtures/server.ts";

let server: TestServer, ada: TestClient;
beforeAll(async () => {
  // Where this runs there can be a real sandbox, whose git would come first.
  const programs = mkdtempSync(join(tmpdir(), "nh-programs-"));
  writeFileSync(join(programs, "bwrap"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  vi.stubEnv("PATH", `${programs}:${process.env.PATH ?? ""}`);
  server = await startTestServer();
  ada = await server.administrator();
});
afterAll(async () => { await server.stop(); vi.unstubAllEnvs(); });

it("lists workspaces without waiting for git, and tells when it knows more", async () => {
  const { workspaceManager: manager, spaces } = server.core.services;
  const space = spaces.get((await ada.call("server.info", {})).user.id);
  const asked: string[] = [];
  const go = Promise.withResolvers<void>();
  manager.ownGit = () => (async ({ root }, job) => { asked.push(`${job.do} ${root.writable}`); await go.promise; return { branch: "main", changed: 3, ahead: 0, behind: 0, partial: false }; }) as GitRunner;
  const ids: string[] = [];
  // One without git is never asked about.
  for (let at = 0; at < 10; at++) { const { id } = await ada.call("workspaces.create", { name: `w${at}`, kind: "scratch" }); ids.push(id); if (at) new Repository(manager.folder(space, id)); }
  const begun = performance.now();
  const listed = await ada.call("workspaces.list", {});
  expect(performance.now() - begun).toBeLessThan(1000);
  expect(listed.map(({ git }) => git)).toEqual(Array(10).fill(null));
  await expect.poll(() => asked).toEqual(["state false"]);
  go.resolve();
  await expect.poll(async () => (await ada.call("workspaces.list", {})).filter(({ git }) => git?.changed === 3).length).toBe(9);
  expect(asked).toHaveLength(9);
});
