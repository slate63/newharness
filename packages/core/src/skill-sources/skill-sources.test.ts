/**
 * A real server with its database.
 * @module-tag slow
 */
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { linkMode, zip, type ZipEntry } from "../../../../tests/fixtures/archives.ts";
import { TestClient } from "../../../../tests/fixtures/client.ts";
import { FakeGitHost, type FakeRepository } from "../../../../tests/fixtures/git-host.ts";
import { startTestServer, type TestServer } from "../../../../tests/fixtures/server.ts";

/** What must never happen when skills come from the repositories of others, against a pretended git host. */
const [first, second, third] = ["a", "b", "c"].map((letter) => letter.repeat(40)) as [string, string, string];
const skill = (name: string, body: string) => `---\nname: ${name}\ndescription: Does ${name}.\n---\n${body}`;

let server: TestServer, host: FakeGitHost, ada: TestClient, repository: FakeRepository;
beforeAll(async () => {
  server = await startTestServer();
  host = await new FakeGitHost("github").listen();
  ada = await server.administrator();
  const { allowedPrivate } = await ada.call("server.settings", {});
  await ada.confirmed("server.updateSettings", { allowedPrivate: [...allowedPrivate, new URL(host.address).host, new URL(host.storage).host] });
  repository = host.repository("maker/skills", {
    refs: { "heads/main": first },
    files: {
      [first]: { LICENSE: "Use it as you like.", "skills/poem/SKILL.md": skill("poem", "Old words."), "skills/poem/old.md": "old", "skills/song/SKILL.md": skill("song", "Sing."), ".claude/skills/poem/SKILL.md": skill("poem", "A copy.") },
      [second]: { LICENSE: "Use it as you like.", "readme.md": "Only this is new.", "skills/poem/SKILL.md": skill("poem", "Old words."), "skills/poem/old.md": "old", "skills/song/SKILL.md": skill("song", "Sing.") },
      [third]: { LICENSE: "Use it as you like.", "skills/poem/SKILL.md": skill("poem", "New words."), "skills/poem/new.md": "new", "skills/song/SKILL.md": skill("song", "Sing.") },
    },
  });
});
afterAll(async () => { host.close(); await server.stop(); });

const poemText = async (client: TestClient) => (await client.call("skills.contents", { id: "user::poem" })).find(({ path }) => path === "SKILL.md")?.text;

describe("skills from the repositories of others", () => {
  it("asks no git host for the list, and names one exact commit for each skill on it", async () => {
    const before = host.requests.length;
    const { skills } = await ada.call("skillSources.picked", {});
    expect(skills.length).toBeGreaterThan(0);
    expect(new Set(skills.map(({ name }) => name)).size).toBe(skills.length);
    expect(skills.every(({ added }) => !added)).toBe(true);
    await ada.call("skillSources.list", {});
    expect(host.requests.length).toBe(before);
  });

  it("adds what was shown and only with the password, wherever the branch has moved, and shows a newer version before it is used", async () => {
    const opened = await ada.call("skillSources.open", { address: `${host.address}/maker/skills` });
    expect(opened.skills.map(({ folder }) => folder)).toEqual(["skills/poem", "skills/song"]);
    const { skills: _skills, url: _url, readAt: _readAt, ...place } = opened;
    const scan = await ada.call("skillSources.stage", { ...place, from: "repository", folder: "skills/poem" });
    expect(scan).toMatchObject({ name: "poem", licenceAdded: true, files: ["LICENSE", "SKILL.md", "old.md"], changes: null, origin: { repository: "maker/skills", folder: "skills/poem", commit: first, picked: null } });
    await expect(ada.call("skills.install", { stagingId: scan.stagingId })).rejects.toMatchObject({ code: "password-required" });
    expect((await ada.call("skills.list", {})).some(({ name }) => name === "poem")).toBe(false);

    repository.refs["heads/main"] = third;
    await ada.confirmed("skills.install", { stagingId: scan.stagingId });
    expect(await poemText(ada)).toContain("Old words.");

    // A commit that leaves the skill as it is makes no newer version.
    repository.refs["heads/main"] = second;
    expect(await ada.call("skillSources.newer", {})).toEqual({ checked: 1, newer: 0, problems: [] });
    repository.refs["heads/main"] = third;
    expect(await ada.call("skillSources.newer", {})).toEqual({ checked: 1, newer: 1, problems: [] });
    expect((await ada.call("skills.list", {})).find(({ name }) => name === "poem")).toMatchObject({ newer: true, origin: { commit: first } });

    await ada.call("skills.update", { id: "user::poem", pinned: true, enabled: false });
    const newer = await ada.call("skillSources.stage", { from: "installed", skillId: "user::poem", newest: false });
    expect(newer.changes).toEqual([{ path: "SKILL.md", state: "changed" }, { path: "new.md", state: "new" }, { path: "old.md", state: "removed" }]);
    const texts = await ada.call("skills.stagedFile", { stagingId: newer.stagingId, path: "SKILL.md" });
    expect([texts.before, texts.text]).toEqual([expect.stringContaining("Old words."), expect.stringContaining("New words.")]);
    await expect(ada.call("skills.stagedFile", { stagingId: newer.stagingId, path: "../../../skills/all/poem/SKILL.md" })).rejects.toMatchObject({ code: "not-found" });
    expect(await poemText(ada)).toContain("Old words.");
    expect(await ada.confirmed("skills.install", { stagingId: newer.stagingId })).toMatchObject({ pinned: true, enabled: false, newer: false, origin: { commit: third } });
    expect(await poemText(ada)).toContain("New words.");
  });

  it("refuses a skill that holds a link, and leaves nothing outside of the fetched copy", async () => {
    const entries = (...more: ZipEntry[]) => zip({ name: "top/bad/SKILL.md", content: skill("bad", "x") }, { name: "top/good/SKILL.md", content: skill("good", "x") }, ...more);
    host.repository("maker/links", { refs: { "heads/main": first } });
    for (const target of ["../good/SKILL.md", "/etc/passwd"]) {
      host.instead = ({ storage }) => (storage ? { headers: { "content-type": "application/zip" }, body: entries({ name: "top/bad/more.md", content: target, mode: linkMode }) } : undefined);
      await ada.call("skillSources.close", {});
      const { skills: _skills, url: _url, readAt: _readAt, ...place } = await ada.call("skillSources.open", { address: `${host.address}/maker/links` });
      await expect(ada.call("skillSources.stage", { ...place, from: "repository", folder: "bad" }), target).rejects.toThrow(/link/);
      expect(await ada.call("skillSources.stage", { ...place, from: "repository", folder: "good" })).toMatchObject({ name: "good" });
      await expect(ada.call("skillSources.stage", { ...place, from: "repository", folder: "../../good" })).rejects.toMatchObject({ code: "not-found" });
    }
    host.instead = undefined;
    await ada.call("skillSources.close", {});
    const fetched = join(server.dir, "data/fetched");
    expect(existsSync(fetched) ? readdirSync(fetched) : []).toEqual([]);
  });

  it("keeps the sources of one person from another, and an API key from all of it", async () => {
    const { skills: _skills, url: _url, readAt: _readAt, ...place } = await ada.call("skillSources.open", { address: `${host.address}/maker/skills` });
    const kept = await ada.call("skillSources.save", place);
    expect(await ada.call("skillSources.list", {})).toHaveLength(1);
    const { code } = await ada.confirmed("users.invite", { role: "member" });
    const bob = new TestClient(server.port);
    await bob.signIn("invitation", { code, username: "bob", password: bob.password });
    await bob.connect();
    expect(await bob.call("skillSources.list", {})).toEqual([]);
    await expect(bob.call("skillSources.delete", { id: kept.id })).rejects.toMatchObject({ code: "not-found" });
    // A member reaches only the hosts on the administrator's list, and not through what somebody else fetched.
    const before = host.requests.length;
    await expect(bob.call("skillSources.stage", { ...place, from: "repository", folder: "skills/poem" })).rejects.toMatchObject({ code: "refused" });
    expect(host.requests.length).toBe(before);
    const { key } = await ada.confirmed("apiKeys.create", { name: "k", access: "change" });
    for (const method of ["skillSources.list", "skillSources.picked", "skillSources.newer"]) {
      expect((await fetch(`http://localhost:${server.port}/api/v1/${method}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: "{}" })).status, method).toBe(403);
    }
    bob.close();
  });
});
