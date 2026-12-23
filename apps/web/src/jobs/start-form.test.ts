import type { Connector, GitHost, Start, StartDraft } from "@newharness/protocol";
import { StartDraft as Draft } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { changeWhen, draftOf, formOf, isPrivate, problemOf, savedHostOf, signingSecret, type StartForm, toolsFor, watchable } from "./start-form.ts";

const host = (address: string, kind: GitHost["kind"] = "github"): GitHost => ({ id: "h", version: 1, kind, address, userName: "ada", rights: [], missing: [], expiresAt: null, problem: "" });
const form = (change: Partial<StartForm> = {}): StartForm => ({ ...formOf(null, "w1", "UTC"), name: "News", prompt: "Look", ...change });
const draft = (change: Partial<StartForm> = {}, hosts: GitHost[] = []): StartDraft => Draft.parse(draftOf(form(change), "w1", hosts));

describe("the form of a start", () => {
  it("waits for the person at a time, and refuses what something from outside asks for", () => {
    expect(draft()).toMatchObject({ when: { kind: "repeat" }, whenAsked: "wait", ifStillGoing: "skip", tellMe: "when-something", tools: [] });
    const outside = changeWhen(form({ does: "agent", mode: "auto-run" }), "address");
    expect(outside).toMatchObject({ whenAsked: "refuse", mode: "ask" });
    // What the person chose stays among those that come from outside.
    expect(changeWhen({ ...outside, whenAsked: "wait" }, "feed").whenAsked).toBe("wait");
    expect(changeWhen(outside, "once").whenAsked).toBe("wait");
  });
  it("makes what the protocol defines, of every kind", () => {
    expect(draft({ when: "once", at: "2027-01-02T09:30" }).when).toEqual({ kind: "once", at: new Date("2027-01-02T09:30").toISOString() });
    expect(draft(changeWhen(form(), "address")).when).toEqual({ kind: "address", check: "secret", perHour: 6 });
    expect(draft({ ...changeWhen(form(), "feed"), url: " https://a.example/feed " }).when).toEqual({ kind: "feed", url: "https://a.example/feed", everyMinutes: 60 });
    expect(draft({ ...changeWhen(form(), "git"), repository: "https://github.com/acme/shop", what: ["releases", "issues"] }).when).toEqual({ kind: "git", repository: "https://github.com/acme/shop", what: ["issues", "releases"], branch: null, everyMinutes: 15 });
    expect(draft({ ...changeWhen(form(), "mail"), accountId: "m", from: " boss " }).when).toEqual({ kind: "mail", accountId: "m", folder: "INBOX", from: "boss", subject: null, everyMinutes: 15 });
    expect(draft(changeWhen(form(), "files")).when).toEqual({ kind: "files", workspaceId: "w1", pattern: "", settleSeconds: 30 });
  });
  it("shows a saved start as it was, and saves it the same", () => {
    const saved: StartDraft = {
      name: "Shop", enabled: false, when: { kind: "git", repository: "https://git.example/a/b", what: ["commits"], branch: "main", everyMinutes: 20 },
      does: { kind: "agent", workspaceId: "w1", ownCopy: false, mode: "plan", limits: { turns: 7, minutes: 8 }, web: true, hosts: false }, prompt: "Look", model: { connectionId: "c", model: "m" },
      ifStillGoing: "after", withLast: true, tellMe: "never", whenAsked: "wait", tools: ["notes.add"],
    };
    const start: Start = { ...saved, id: "s", version: 3, nextRunAt: null, last: null, address: null, problem: "" };
    expect(draftOf(formOf(start, "other", "UTC"), "w1", [])).toEqual(saved);
    expect(draftOf(formOf({ ...start, does: { kind: "chat", projectId: "p", web: false } }, "", "UTC"), "", []).does).toEqual({ kind: "chat", projectId: "p", web: false });
  });
  it("leaves out what does not belong to only telling", () => {
    expect(draft({ does: "tell", prompt: "", web: true, tools: ["notes.add"], model: { connectionId: "c", model: "m" } })).toMatchObject({ does: { kind: "tell" }, tools: [], model: null, tellMe: "always" });
  });
  it("names what is missing", () => {
    const problem = (change: Partial<StartForm>, hosts: GitHost[] = []) => problemOf(form(change), hosts, Date.parse("2026-12-23T00:00:00Z"));
    expect(problem({})).toBeNull();
    expect(problem({ name: " " })).toBe("name");
    expect(problem({ prompt: "" })).toBe("task");
    expect(problem({ prompt: "", does: "tell" })).toBeNull();
    expect(problem({ when: "once", at: "" })).toBe("time");
    expect(problem({ when: "once", at: "2026-01-01T00:00" })).toBe("past");
    expect(problem({ when: "once", at: "2026-01-01T00:00", enabled: false })).toBeNull();
    expect(problem({ ...changeWhen(form(), "feed"), url: "feed" })).toBe("feed");
    expect(problem({ ...changeWhen(form(), "feed"), url: "https://a.example/", every: "14" })).toBe("number");
    expect(problem({ ...changeWhen(form(), "git"), repository: "acme/shop" })).toBe("repository");
    const shop = { ...changeWhen(form(), "git"), repository: "https://github.com/acme/shop", every: "5" };
    expect(problem(shop)).toBe("number");
    expect(problem(shop, [host("https://github.com")])).toBeNull();
    expect(problem({ ...shop, every: "15", what: [] })).toBe("what");
    expect(problem(changeWhen(form(), "mail"))).toBe("account");
    expect(problem({ ...changeWhen(form(), "files"), watched: "" })).toBe("workspace");
    expect(problem({ does: "agent", turns: "0" })).toBe("number");
  });
});

describe("what starts work", () => {
  it("is private for mail, files and a repository on a saved host only", () => {
    const hosts = [host("https://git.example:8443")];
    const git = (repository: string) => isPrivate({ when: "git", repository }, hosts);
    expect((["repeat", "once", "address", "feed"] as const).map((when) => isPrivate({ when, repository: "" }, hosts))).toEqual([false, false, false, false]);
    expect([isPrivate({ when: "mail", repository: "" }, hosts), isPrivate({ when: "files", repository: "" }, hosts)]).toEqual([true, true]);
    expect([git("https://git.example:8443/a/b"), git("https://GIT.example.:8443/a/b"), git("https://git.example/a/b"), git("https://github.com/a/b"), git("nothing")]).toEqual([true, true, false, false, false]);
    expect(savedHostOf("https://git.example:8443/a/b", hosts)?.userName).toBe("ada");
  });
  it("cannot be failed runs on a host that does not tell of them", () => {
    expect(watchable(host("https://a.example", "forgejo"))).not.toContain("failed-runs");
    expect(watchable(host("https://a.example", "gitea"))).not.toContain("failed-runs");
    expect(watchable(host("https://a.example", "gitlab"))).toContain("failed-runs");
    expect(watchable(undefined)).toContain("failed-runs");
    const forgejo = [host("https://a.example", "forgejo")];
    const failed = { ...changeWhen(form(), "git"), repository: "https://a.example/a/b", what: ["failed-runs" as const] };
    expect(problemOf(failed, forgejo)).toBe("what");
  });
});

it("writes a secret as Standard Webhooks does, for the same key", () => {
  const bytes = Buffer.from([...Array(32).keys()].map((index) => 255 - index * 7 % 256));
  expect(signingSecret(`st_${bytes.toString("base64url")}`)).toBe(`whsec_${bytes.toString("base64")}`);
});

it("offers the tools that are there and do not always ask, by the names the assistant uses", () => {
  const tool = (name: string, more: object = {}) => ({ name, description: "", setting: "ask", ...more });
  const server = (id: string, name: string, more: object = {}): Connector => ({ id, name, enabled: true, state: "ready", transport: { type: "remote" }, tools: [tool("add")], ...more }) as unknown as Connector;
  const list = [
    server("a", "My Notes", { tools: [tool("add"), tool("send", { asks: "always" }), tool("drop", { setting: "block" }), tool("page", { forModel: false })] }),
    server("b", "Off", { enabled: false }), server("c", "Broken", { state: "failed" }), server("d", "NewHarness", { transport: { type: "built-in" } }), server("e", "Shop", { workspaceId: "w1" }),
  ];
  expect(toolsFor(list, "w1").map(({ full }) => full)).toEqual(["my-notes.add", "shop.add"]);
  expect(toolsFor(list, null)).toEqual([{ full: "my-notes.add", label: "My Notes: add" }]);
});
