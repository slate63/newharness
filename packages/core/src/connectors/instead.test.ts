import { describe, expect, it } from "vitest";
import type { ConnectorDraft } from "@newharness/protocol";
import { packageRunner, readConfig } from "./config.ts";
import { insteadOf } from "./instead.ts";
import { services } from "./services.ts";

const hint = (command: string, ...args: string[]) => { const run = packageRunner(command, args); return run && insteadOf(run); };
const read = (entry: object, runsPrograms = false) => readConfig(JSON.stringify({ mcpServers: { it: entry } }), { runsPrograms })[0] as ConnectorDraft;
const bridge = (...args: string[]) => read({ command: "npx", args: ["-y", "mcp-remote", ...args] });

describe("what to use instead of a program", () => {
  it.each([
    ["@modelcontextprotocol/server-github", "github"], ["@modelcontextprotocol/server-gitlab", "gitlab"], ["@modelcontextprotocol/server-slack", "slack"], ["@modelcontextprotocol/server-gdrive", "google-drive"],
    ["@notionhq/notion-mcp-server", "notion"], ["@sentry/mcp-server", "sentry"], ["@upstash/context7-mcp", "context7"],
  ])("%s is a service of the list", (name, serviceId) => {
    const service = services.find(({ id }) => id === serviceId);
    expect(hint("npx", "-y", name)).toEqual({ serviceId, text: `${service?.name} can be connected without a program.` });
  });
  it.each([
    ["@modelcontextprotocol/server-filesystem", "Use a workspace for files on the server, or connect an account with files."],
    ["mcp-server-fetch", "NewHarness can open and search web pages itself. Ask the administrator to switch it on."], ["@modelcontextprotocol/server-brave-search", "NewHarness can open and search web pages itself. Ask the administrator to switch it on."],
    ["mcp-server-git", "Agent work can use git in a workspace."], ["@modelcontextprotocol/server-memory", "NewHarness has a memory of its own."],
    ["mcp-server-time", "This is not needed here."], ["@modelcontextprotocol/server-sequential-thinking", "This is not needed here."],
    ...["@playwright/mcp", "chrome-devtools-mcp", "@modelcontextprotocol/server-postgres"].map((name) => [name, "It can run on another computer and be added here by its address."]),
  ] as [string, string][])("%s has a sentence", (name, text) => { expect(hint("npx", "-y", name)).toEqual({ serviceId: null, text }); });
  it("does not look at the version, nor at how the program is started", () => {
    for (const name of ["mcp-server-git@2026.1.1", "mcp-server-git==2026.1.1", "mcp-server-git>=1", "mcp-server-git[all]"]) expect(hint("uvx", name)?.text, name).toBe("Agent work can use git in a workspace.");
    expect(hint("uvx", "--from", "mcp-server-git", "other")?.text).toBe("Agent work can use git in a workspace.");
    for (const name of ["@playwright/mcp@latest", "@playwright/mcp@^1.2"]) expect(hint("npx", name)?.text, name).toContain("another computer");
  });
  it("knows nothing of others", () => { for (const name of ["db-server", "constructor", "@modelcontextprotocol/server-github-2", "server-github"]) expect(hint("npx", name), name).toBeNull(); });
  it("stands in a draft only where programs cannot run", () => {
    const entry = { command: "npx", args: ["mcp-server-fetch"] };
    expect(read(entry).instead?.text).toMatch(/^NewHarness can open/);
    expect(read({ command: "mcp-server-fetch" }).instead?.text).toMatch(/^NewHarness can open/);
    expect(read(entry, true)).not.toHaveProperty("instead");
    expect(read({ command: "npx", args: ["db-server"] })).not.toHaveProperty("instead");
  });
});

describe("a program that only passes calls on", () => {
  const warning = "This program only passes calls on to x.example. NewHarness connects to it directly.";
  it("becomes an address, with its secret header lifted out", () => {
    for (const runsPrograms of [true, false]) {
      expect(read({ command: "npx", args: ["-y", "mcp-remote", "https://x.example/mcp", "--header", "Authorization: Bearer abc", "--header", "X-Team:garden"] }, runsPrograms)).toEqual({
        name: "it", bundleId: null, description: "", warnings: [warning],
        transport: { type: "remote", url: "https://x.example/mcp", headers: { "X-Team": "garden" }, secretHeaders: ["Authorization"], clientId: "" },
        wanted: [{ name: "Authorization", title: "Authorization", help: "", secret: true, required: true, initial: "Bearer abc" }],
      });
    }
  });
  it("is recognised with a version, as a package and as a command of its own", () => {
    for (const entry of [{ command: "npx", args: ["mcp-remote@latest", "https://x.example/mcp"] }, { command: "npx", args: ["-p", "mcp-remote@0.1.2", "mcp-remote", "https://x.example/mcp"] }, { command: "/usr/bin/mcp-remote", args: ["https://x.example/mcp", "3334", "--transport", "http-only", "--allow-http"] }]) {
      expect(read(entry)).toMatchObject({ transport: { type: "remote", url: "https://x.example/mcp", headers: {} }, warnings: [warning] });
    }
  });
  it("shows the host that is really contacted", () => { expect(bridge("https://good.example@x.example/mcp").warnings).toEqual([warning]); });
  it("fills a header from its environment, and keeps what is secret apart", () => {
    const from = (env: object, header: string) => read({ command: "npx", args: ["mcp-remote", "https://x.example/mcp", "--header", header], env });
    const named = from({ AUTH_HEADER: "Bearer abc", UNUSED_KEY: "k" }, "Authorization:${AUTH_HEADER}");
    expect(named.transport).toMatchObject({ headers: { Authorization: "${AUTH_HEADER}" }, secretHeaders: [] });
    expect(named.wanted).toEqual([expect.objectContaining({ name: "AUTH_HEADER", secret: true, initial: "Bearer abc" })]);
    // A name that says nothing, for a header that does.
    const hidden = from({ HDR: "Bearer abc" }, "Authorization: ${HDR}");
    expect(hidden.transport).toMatchObject({ headers: {}, secretHeaders: ["Authorization"] });
    expect(hidden.wanted).toEqual([expect.objectContaining({ name: "Authorization", secret: true, initial: "Bearer abc" })]);
    expect(from({ HDR: "" }, "Authorization: ${HDR}").wanted).toEqual([expect.objectContaining({ name: "HDR", secret: true, initial: "" })]);
    for (const draft of [named, hidden]) expect(JSON.stringify(draft.transport)).not.toContain("abc");
  });
  it("says which of its options were left out, without what they hold", () => {
    const { warnings } = bridge("https://x.example/mcp", "--ignore-tool", "delete*", "--static-oauth-client-info", '{"client_secret":"s3"}', "--debug");
    expect(warnings).toEqual([warning, "Left out, because they mean nothing here: --ignore-tool, --static-oauth-client-info."]);
  });
  it("stays a program when it names no address, or is another one", () => {
    for (const args of [[], ["--debug"], ["file:///etc/passwd"], ["nowhere"]]) expect(bridge(...args).transport.type).toBe("program");
    expect(read({ command: "npx", args: ["-p", "mcp-remote", "mcp-remote-client", "https://x.example/mcp"] }).transport.type).toBe("program");
  });
});
