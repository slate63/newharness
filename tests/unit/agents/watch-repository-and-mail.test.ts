import { afterEach, describe, expect, it, vi } from "vitest";
import { sendMail } from "../../../packages/core/src/personal/for-others.ts";
import { privateMaterial } from "../../../packages/core/src/permissions/private-material.ts";
import type { AccountTransport, StartDraft } from "../../../packages/protocol/src/index.ts";
import { member } from "../../fixtures/assistant.ts";
import { FakeGitHost } from "../../fixtures/git-host.ts";
import { startMailServer } from "../../fixtures/mail-server.ts";
import { makeCertificate } from "../../fixtures/sealed.ts";
import { draft, minute, setUp } from "../../fixtures/watching.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => { vi.useRealTimers(); for (const stop of cleanup.splice(0)) await stop(); });
const quarter = 15 * minute;
const attached = ["file what-started-this.md"];

describe("a repository", () => {
  type When = Extract<StartDraft["when"], { kind: "git" }>;
  const at = "2026-12-22T09:00:00Z", token = "kingfisher-one";
  async function repository({ kind = "github", signedIn = true }: { kind?: FakeGitHost["kind"]; signedIn?: boolean } = {}) {
    const host = await new FakeGitHost(kind).listen();
    cleanup.push(() => host.close());
    Object.assign(host, { tokens: [token], account: { login: "ada-at-host", scopes: "repo" } });
    const shop = host.repository("acme/shop", { refs: { "heads/main": "a".repeat(40) }, pulls: [{ number: 1, title: "Old", body: "", login: "grace", at }] });
    const t = await setUp();
    await t.ada.confirmed("server.updateSettings", { allowedPrivate: [...(await t.ada.call("server.settings", {})).allowedPrivate, new URL(host.address).host] });
    const signIn = async () => (await t.ada.confirmed("gitHosts.save", { address: host.address, token })).id;
    const hostId = signedIn ? await signIn() : "";
    const when = (change: Partial<When> = {}): When => ({ kind: "git", repository: `${host.address}/acme/shop`, what: ["pull-requests"], branch: null, everyMinutes: 15, ...change });
    const pull = (number: number, login: string) => { shop.pulls.unshift({ number, title: `Change ${number}`, body: `Text ${number}`, login, at }); };
    return { ...t, host, shop, when, pull, signIn, hostId, read: (id: string) => privateMaterial(t.services, t.space, t.runs(id)[0]?.conversationId as string) };
  }

  it("starts work for a pull request of somebody else, and none for one that the account of the sign-in opened", async () => {
    const t = await repository();
    const id = await t.save(draft(t.when()));
    await t.look(id);
    t.pull(2, "Ada-at-host");
    await t.later(id, quarter);
    expect(t.runs(id)).toEqual([]);
    t.pull(3, "grace");
    await t.later(id, quarter);
    expect(t.runs(id).map(({ content }) => content)).toEqual([`Event: New pull request\nTitle: #3 Change 3\nAuthor: grace\nAddress: ${t.host.address}/acme/shop/pull/3\n\nText 3`]);
    await t.later(id, quarter);
    expect(t.runs(id)).toHaveLength(1);
  });
  it("read with an account brings private news, and read without one it does not", async () => {
    for (const signedIn of [true, false]) {
      const t = await repository({ signedIn });
      const id = await t.save(draft(t.when()));
      await t.look(id);
      t.pull(2, "grace");
      await t.later(id, quarter);
      await expect.poll(() => t.runs(id).map(({ state }) => state), { timeout: 10_000 }).toEqual(["finished"]);
      expect(t.read(id)).toEqual(signedIn ? attached : []);
      expect(t.host.requests.some(({ headers, path }) => path.includes("/pulls") && headers.authorization !== undefined)).toBe(signedIn);
      vi.useRealTimers();
    }
  });
  it("is asked every 5 minutes only with a sign-in, also when that is removed later", async () => {
    const t = await repository({ signedIn: false });
    await expect(t.save(draft(t.when({ everyMinutes: 5 })))).rejects.toMatchObject({ code: "invalid", message: "Without a saved sign-in for 127.0.0.1, it can be asked every 15 minutes at most." });
    // One that is off asks nobody.
    await t.save(draft(t.when({ everyMinutes: 5 }), { enabled: false }));
    const hostId = await t.signIn();
    const id = await t.save(draft(t.when({ everyMinutes: 5 })));
    await t.look(id);
    expect(t.waits(id)).toBe(5);
    await t.ada.confirmed("gitHosts.remove", { id: hostId });
    await t.later(id, 5 * minute);
    expect(t.waits(id)).toBe(15);
  });
  it("tells a pull request from an issue with the same number, and one repository from another", async () => {
    const t = await repository();
    const id = await t.save(draft(t.when({ what: ["pull-requests", "issues"] })));
    await t.look(id);
    t.pull(2, "grace");
    await t.later(id, quarter);
    t.shop.issues.unshift({ number: 2, title: "Broken", body: "", login: "grace", at });
    await t.later(id, quarter);
    expect(t.runs(id).map(({ content }) => content?.split("\n")[0])).toEqual(["Event: New issue", "Event: New pull request"]);
    const other = t.host.repository("acme/other");
    await t.ada.call("starts.save", { id, start: draft(t.when({ repository: `${t.host.address}/acme/other` })) });
    await t.look(id);
    other.pulls.unshift({ number: 2, title: "Elsewhere", body: "", login: "grace", at });
    await t.later(id, quarter);
    expect(t.runs(id)[0]?.content).toContain("#2 Elsewhere");
  });
  it("is asked with the mark of the last answer, and what stands there does not change when nothing is new", async () => {
    const t = await repository();
    const id = await t.save(draft(t.when()));
    await t.look(id);
    const kept = () => (JSON.parse(String(t.space.db.get("SELECT body FROM start_state WHERE start_id = ?", id)?.body)) as { watch: unknown }).watch;
    const before = kept();
    await t.later(id, quarter);
    expect(t.host.requests.at(-1)?.headers["if-none-match"]).toBeDefined();
    expect(kept()).toEqual(before);
    expect(t.runs(id)).toEqual([]);
  });
  it("whose host asks to wait is left alone for as long, and that is no failure", async () => {
    const t = await repository();
    const id = await t.save(draft(t.when()));
    await t.look(id);
    t.host.instead = () => ({ status: 429, headers: { "retry-after": "7200" } });
    await t.later(id, quarter);
    expect(t.waits(id)).toBe(120);
    expect(t.starts.get(t.space, id).enabled).toBe(true);
    t.host.instead = undefined;
    t.pull(2, "grace");
    await t.later(id, 121 * minute);
    expect(t.runs(id)).toHaveLength(1);
  });
  it("is not asked while the server is offline, which is no failure", async () => {
    const t = await repository();
    const id = await t.save(draft(t.when()));
    await t.ada.confirmed("server.updateSettings", { offline: true });
    const asked = t.host.requests.length;
    await t.look(id);
    expect(t.starts.get(t.space, id)).toMatchObject({ enabled: true, problem: "The server's offline mode is on." });
    expect(t.host.requests).toHaveLength(asked);
  });
  it("is refused when it is none, is not there, has a host this person may not use, or cannot tell of what was chosen", async () => {
    const t = await repository({ kind: "forgejo", signedIn: false });
    const bob = await member(t.server, t.ada);
    for (const repository of ["acme/shop", "https://github.com/acme", "git@github.com:acme/shop.git"]) await expect(t.save(draft(t.when({ repository }))), repository).rejects.toMatchObject({ code: "invalid", message: "That is not the address of a repository." });
    await expect(t.save(draft(t.when({ repository: `${t.host.address}/acme/none` })))).rejects.toThrow("The git host does not know this repository, or the token may not see it.");
    await expect(t.save(draft(t.when({ repository: "https://git.example/a/b" })), bob)).rejects.toThrow("git.example is not on the administrator's list of hosts. Ask them to add it.");
    await expect(t.save(draft(t.when({ what: ["issues", "failed-runs"] })))).rejects.toThrow("127.0.0.1 cannot tell of failed runs in this repository.");
    expect(t.starts.list(t.space)).toEqual([]);
  });
  it("asks nobody outside for a start that cannot be saved anyway", async () => {
    const t = await repository({ signedIn: false });
    await expect(t.save(draft(t.when(), { prompt: " " }))).rejects.toThrow("Say what should be done.");
    expect(t.host.requests).toEqual([]);
  });
});

describe("mail", () => {
  type When = Extract<StartDraft["when"], { kind: "mail" }>;
  const certificate = makeCertificate("IP:127.0.0.1");
  const letter = ({ from = "Grace <grace@example.com>", subject = "Friday", body = "Does Friday work?" } = {}) =>
    `From: ${from}\r\nTo: ada@example.com\r\nSubject: ${subject}\r\nMessage-ID: <1@example.com>\r\nDate: Tue, 22 Dec 2026 09:00:00 +0000\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`;
  async function mailbox() {
    const mail = await startMailServer({ certificate, security: "tls", password: "kingfisher" });
    cleanup.push(mail.close);
    const hosts = [`127.0.0.1:${mail.imap}`, `127.0.0.1:${mail.smtp}`];
    const transport: AccountTransport = {
      type: "account", provider: "test", user: "ada", calendar: null, contacts: null, files: null, certificate: certificate.fingerprint,
      mail: { imap: hosts[0] as string, smtp: hosts[1] as string, smtpSecurity: "tls", from: "Ada <ada@example.com>" },
    };
    const t = await setUp();
    await t.ada.confirmed("server.updateSettings", { allowedPrivate: [...(await t.ada.call("server.settings", {})).allowedPrivate, ...hosts] });
    const { id: accountId } = await t.services.connectors.save(t.space.id, { name: "Mail", scope: "personal", transport, values: { password: "kingfisher" }, serviceId: "test" });
    const shown = async () => (await t.ada.call("connectors.list", {})).find((each) => each.id === accountId);
    const enable = (enabled: boolean) => t.ada.confirmed("connectors.enable", { id: accountId, enabled });
    await enable(true);
    await t.ada.confirmed("connectors.consent", { id: accountId, consent: (await shown())?.consent as string });
    await expect.poll(async () => (await shown())?.state, { timeout: 10_000 }).toBe("ready");
    const when = (change: Partial<When> = {}): When => ({ kind: "mail", accountId, folder: "INBOX", from: null, subject: null, everyMinutes: 15, ...change });
    return { ...t, mail, accountId, enable, when };
  }

  it("that comes in starts one run, which holds it as private material", async () => {
    const t = await mailbox();
    t.mail.put("INBOX", letter({ subject: "Before" }));
    const id = await t.save(draft(t.when({ everyMinutes: 5 })));
    await t.look(id);
    expect(t.runs(id)).toEqual([]);
    expect(t.waits(id)).toBe(5);
    t.mail.put("INBOX", letter());
    await t.later(id, quarter);
    await t.later(id, quarter);
    expect(t.runs(id).map(({ content }) => content)).toEqual(["Event: New mail\nTitle: Friday\nAuthor: Grace <grace@example.com>\n\nDoes Friday work?"]);
    await expect.poll(() => t.runs(id).map(({ state }) => state), { timeout: 10_000 }).toEqual(["finished"]);
    expect(privateMaterial(t.services, t.space, t.runs(id)[0]?.conversationId as string)).toEqual(attached);
  });
  it("from another sender than the one that was named starts nothing", async () => {
    const t = await mailbox();
    const id = await t.save(draft(t.when({ from: "grace@example.com", subject: "invoice" })));
    await t.look(id);
    t.mail.put("INBOX", letter({ from: "bob@example.com", subject: "Invoice 7" }));
    t.mail.put("INBOX", letter({ subject: "Lunch" }));
    await t.later(id, quarter);
    expect(t.runs(id)).toEqual([]);
    t.mail.put("INBOX", letter({ subject: "Invoice 8" }));
    await t.later(id, quarter);
    expect(t.runs(id)).toHaveLength(1);
    expect(t.runs(id)[0]?.content).toContain("Invoice 8");
  });
  it("by which the person is told of a run starts no other", async () => {
    const t = await mailbox();
    const id = await t.save(draft(t.when()));
    await t.look(id);
    t.mail.put("INBOX", letter());
    await t.later(id, quarter);
    await expect.poll(() => t.runs(id).map(({ state }) => state), { timeout: 10_000 }).toEqual(["finished"]);
    await sendMail(t.services, t.space.id, t.accountId, { subject: "News is done", text: "Rain." });
    t.mail.put("INBOX", t.mail.sent[0]?.bytes as Buffer);
    for (let time = 0; time < 2; time++) await t.later(id, quarter);
    expect(t.runs(id)).toHaveLength(1);
  });
  it("waits while its account is switched off, for as long as that takes, and then starts one run", async () => {
    const t = await mailbox();
    const id = await t.save(draft(t.when()));
    await t.look(id);
    await t.enable(false);
    t.mail.put("INBOX", letter());
    for (let time = 0; time < 12; time++) await t.later(id, quarter);
    expect(t.runs(id)).toEqual([]);
    expect(t.starts.get(t.space, id)).toMatchObject({ enabled: true, problem: "This account is switched off." });
    expect(t.waits(id)).toBe(15);
    await t.enable(true);
    await t.later(id, quarter);
    expect(t.runs(id)).toHaveLength(1);
    expect(t.starts.get(t.space, id).problem).toBe("");
    expect(t.told.filter((state) => state.includes("switched off"))).toEqual([]);
  });
  it("ends the start when its account was removed, and tells the person once", async () => {
    const t = await mailbox();
    const id = await t.save(draft(t.when()));
    await t.look(id);
    await t.ada.confirmed("connectors.delete", { id: t.accountId });
    await t.later(id, quarter);
    await t.later(id, quarter);
    const problem = "News is switched off: That account is no longer connected.";
    expect(t.starts.get(t.space, id)).toMatchObject({ enabled: false, problem });
    expect(t.told).toEqual([problem]);
  });
  it("counts a server that cannot be used as a failure, and never repeats the password it was sent", async () => {
    const t = await mailbox();
    const id = await t.save(draft(t.when()));
    await t.look(id);
    t.mail.folders.set("kingfisher", { validity: 1, next: 1, mails: [] });
    t.mail.folders.delete("INBOX");
    await t.later(id, quarter);
    const { problem, enabled } = t.starts.get(t.space, id);
    expect(enabled).toBe(true);
    expect(problem).toMatch(/^There is no folder "INBOX"\. There are: .*\[hidden\]/);
    expect(problem).not.toContain("kingfisher");
    await t.later(id, quarter);
    expect(t.waits(id)).toBe(30);
  });
  it("is refused in a folder that is not there and in the account of somebody else, and is not asked for while the server is offline", async () => {
    const t = await mailbox();
    const bob = await member(t.server, t.ada);
    await expect(t.save(draft(t.when()), bob)).rejects.toMatchObject({ code: "not-found", message: "That account is no longer connected." });
    await expect(t.save(draft(t.when({ folder: "Work" })))).rejects.toMatchObject({ code: "invalid", message: expect.stringContaining('There is no folder "Work".') as string });
    const id = await t.save(draft(t.when()));
    await t.ada.confirmed("server.updateSettings", { offline: true });
    await t.look(id);
    expect(t.starts.get(t.space, id)).toMatchObject({ enabled: true, problem: "The server's offline mode is on." });
  });
});
