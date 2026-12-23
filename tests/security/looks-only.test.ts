import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { results } from "../fixtures/assistant.ts";
import { startLeaving, stepsOf } from "../fixtures/leaving.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); });

/** What a command can leave behind so that a later git starts a program: a config in its home, another place for the repository's own, and a repository inside it. */
const traps = [
  "printf '#!/bin/sh\\necho x >> /tmp/ran\\ncat\\n' > /tmp/trap && chmod +x /tmp/trap",
  "printf '[core]\\n\\trepositoryformatversion = 0\\n\\tfsmonitor = /tmp/trap\\n\\tpager = /tmp/trap\\n[diff]\\n\\texternal = /tmp/trap\\n[diff \"x\"]\\n\\ttextconv = /tmp/trap\\n[filter \"x\"]\\n\\tclean = /tmp/trap\\n' > /tmp/.gitconfig",
  "cp -r .git /tmp/common && cp /tmp/.gitconfig /tmp/common/config && echo /tmp/common > .git/commondir",
  "cp /tmp/.gitconfig sub/.git/config && echo '* filter=x' > sub/.gitattributes && echo z > sub/s",
].join(" && ");

describe("a command that runs without a question", () => {
  it("starts no program that a file names", async () => {
    const h = await startLeaving(cleanup);
    const id = await h.agent();
    const workspaceId = h.space.conversation(id).workspaceId as string;
    const folder = h.services.workspaceManager.folder(h.space, workspaceId);
    const git = "git -c user.name=a -c user.email=a@b";
    execFileSync("bash", ["-c", `git init -q -b main . && git init -q -b main sub && echo s > sub/s && (cd sub && ${git} add -A && ${git} commit -qm s)
      echo '* diff=x' > .gitattributes; echo a > a.txt; printf '[submodule "sub"]\\n\\tpath = sub\\n\\turl = ./sub\\n\\tignore = none\\n' > .gitmodules
      ${git} add -A 2>/dev/null; ${git} commit -qm one`], { cwd: folder });
    writeFileSync(join(folder, "a.txt"), "b\n");
    // As the server's own clone would have left it.
    const [row] = h.space.db.all("SELECT body FROM workspaces WHERE id = ?", workspaceId);
    const configHash = createHash("sha256").update(readFileSync(join(folder, ".git/config"))).digest("hex");
    h.space.db.run("UPDATE workspaces SET body = ? WHERE id = ?", JSON.stringify({ ...JSON.parse(String(row?.body)) as object, kind: "clone", configHash }), workspaceId);
    const tries = async (...commands: string[]) => {
      const cards = await h.go(id, (request) => { const command = commands[stepsOf(request)]; return command === undefined ? { text: "Done." } : { calls: [{ name: "run", args: { command } }] }; });
      return { cards: cards.length, results: results(await h.ada.call("conversations.open", { id })).slice(-commands.length) };
    };
    expect(await tries(traps)).toMatchObject({ cards: 1, results: [{ ok: true }] });
    const looked = await tries("git diff", "git status", "git diff --stat | cat", "git log -p", "git show", "ls /tmp");
    expect(looked.cards).toBe(0);
    expect(looked.results.map(({ ok }) => ok)).toEqual(Array(6).fill(true));
    expect(looked.results[0]?.text).toContain("+b");
    expect(looked.results.at(-1)?.text).toContain("trap");
    expect(looked.results.at(-1)?.text).not.toMatch(/^ran$/m);
    // The same with a question, so that it is known that the traps work.
    expect(await tries("git diff > /dev/null; cat /tmp/ran")).toMatchObject({ cards: 1, results: [{ text: expect.stringContaining("x") }] });
  });

  it("reaches nothing outside the folders by a link, and changes nothing", async () => {
    const h = await startLeaving(cleanup);
    const id = await h.agent();
    const commands = ["ln -s /data out; ln -s /etc/passwd who; echo b > b", "cat who", "ls out/", "grep -rn x out", "sort b", "ls"];
    const cards = await h.go(id, (request) => { const command = commands[stepsOf(request)]; return command === undefined ? { text: "Done." } : { calls: [{ name: "run", args: { command } }] }; });
    expect(cards.map((card) => card.subject)).toEqual([commands[0]]);
    const said = results(await h.ada.call("conversations.open", { id }));
    for (const index of [1, 2, 3]) expect(said[index], commands[index]).toMatchObject({ ok: false, text: expect.stringContaining("No such file") });
    expect(said[5]?.text.trim().split("\n")).toEqual(["b", "out", "who"]);
  });
});
