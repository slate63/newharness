import type { Connector, ServerTransport } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { argumentHint, commandAsConfig, draftParams, emptyForm, formOf, isEditable, isWebAddress, newPair, nextStep, promptCommand, readForm, signInEnd, valueNames, whereItRuns, withFormValues } from "./form.ts";
import { readEntered, startValues, type FormField } from "./request-form.ts";

const program: ServerTransport = { type: "program", command: "npx", args: ["-y", "files", "${ROOT}"], environment: { MODE: "${MODE:-read}" }, secretEnvironment: ["TOKEN"] };

describe("a connector's definition", () => {
  it("keeps secret values out of it", () => {
    const { transport, values } = readForm({ ...emptyForm("program"), command: " npx ", args: "-y\n  two words\n\n", pairs: [newPair({ name: "MODE", value: "read" }), newPair({ name: " TOKEN ", value: "s3cret", secret: true }), newPair({ value: "nameless" })] });
    expect(transport).toEqual({ type: "program", command: "npx", args: ["-y", "  two words"], environment: { MODE: "read" }, secretEnvironment: ["TOKEN"] });
    expect(values).toEqual({ TOKEN: "s3cret" });
    expect(JSON.stringify(transport)).not.toContain("s3cret");
  });
  it("survives being opened and saved again, leaving saved secrets alone", () => {
    expect(readForm(formOf("x", program))).toEqual({ transport: program, values: {} });
    const remote: ServerTransport = { type: "remote", url: "https://a.example/mcp", headers: { "X-Team": "1" }, secretHeaders: ["Authorization"], clientId: "abc" };
    expect(readForm(formOf("x", remote)).transport).toEqual(remote);
    // The form does not show the permissions, so it must not lose them.
    expect(readForm(formOf("x", { ...remote, scopes: ["read"] })).transport).toEqual({ ...remote, scopes: ["read"] });
  });
  it("keeps the secret of a client ID apart from the definition", () => {
    const given = { ...emptyForm("remote"), url: "https://a.example/mcp", clientId: "abc", hasSecret: true, secret: "s3cret" };
    expect(readForm(given)).toEqual({ transport: { type: "remote", url: "https://a.example/mcp", headers: {}, secretHeaders: [], clientId: "abc", clientSecret: true }, values: { client_secret: "s3cret" } });
    // Opened and saved again it stays, and without the tick it goes.
    const saved = formOf("x", readForm(given).transport);
    expect(saved).toMatchObject({ hasSecret: true, secret: "", secretSaved: true });
    expect(readForm(saved)).toEqual({ transport: readForm(given).transport, values: {} });
    expect(readForm({ ...given, hasSecret: false })).toEqual({ transport: { type: "remote", url: "https://a.example/mcp", headers: {}, secretHeaders: [], clientId: "abc" }, values: {} });
  });
  it("counts the time of a sign-in even when this clock and the server's differ", () => {
    const now = Date.parse("2026-01-01T12:00:00Z");
    const after = (minutes: number) => (signInEnd(new Date(now + minutes * 60_000).toISOString(), now) - now) / 60_000;
    expect([after(15), after(10), after(200), after(-3)]).toEqual([15, 10, 15, 15]);
  });
  it("knows which values it can be given", () => {
    expect(valueNames({ transport: program, missingValues: ["TOKEN", "extra"] })).toEqual(["TOKEN", "extra", "ROOT", "MODE"]);
  });
  it("sends only the values that were filled in", () => {
    const draft = { name: "a", transport: program, wanted: [], bundleId: "b1", description: "", warnings: [] };
    expect(draftParams(draft, " a ", { TOKEN: "x", ROOT: "" }, "shared", true)).toEqual({ name: "a", scope: "shared", transport: program, bundleId: "b1", values: { TOKEN: "x" }, sharedCredential: true });
    expect(draftParams(draft, "a", {}, "personal", true)).not.toHaveProperty("sharedCredential");
  });
  it("describes itself", () => {
    expect(whereItRuns(program)).toBe("npx -y files ${ROOT}");
    expect(whereItRuns({ type: "remote", url: "https://a.example:8443/mcp", headers: {}, secretHeaders: [], clientId: "" })).toBe("a.example:8443");
    expect(["https://a.example", "javascript:alert(1)", "file:///x", "a.example"].map(isWebAddress)).toEqual([true, false, false, false]);
    expect([nextStep({ state: "needs-host" }), nextStep({ state: "ready" })]).toEqual(["host", null]);
    expect(promptCommand("My notes 2.0", "daily")).toBe("My-notes-2-0:daily");
    expect(argumentHint([{ name: "day", required: true }, { name: "tag", required: false }])).toBe("<day> [tag]");
  });
});

describe("a form a connector asks for", () => {
  const field = (name: string, change: Partial<FormField> = {}): FormField => ({ name, label: name, help: "", type: "text", options: [], required: false, initial: "", ...change });
  const fields = [field("a", { required: true }), field("n", { type: "number" }), field("b", { type: "boolean" }), field("c", { type: "choice", options: ["x"], initial: "x" })];
  it("starts from what the connector suggests", () => {
    expect(startValues(fields)).toEqual({ a: "", n: "", b: "false", c: "x" });
  });
  it("returns typed values and leaves out what is empty", () => {
    expect(readEntered(fields, { a: "hi", n: "2,5", b: "true", c: "x" })).toEqual({ values: { a: "hi", n: 2.5, b: true, c: "x" }, problems: {} });
    expect(readEntered(fields, { a: "hi", n: "", b: "false", c: "" }).values).toEqual({ a: "hi", b: false });
  });
  it("names what is missing or wrong", () => {
    expect(readEntered(fields, { a: " ", n: "many", b: "false" }).problems).toEqual({ a: "required", n: "number" });
  });
});

it("does not ask for the path of the workspace that named a server, only of one the person wrote", () => {
  const transport = { type: "program" as const, command: "db", args: ["${workspaceFolder}", "${MY_PROJECT_DIR}", "${LEVEL}"], environment: {}, secretEnvironment: [] };
  expect(valueNames({ transport, missingValues: [], workspaceId: "w" })).toEqual(["LEVEL"]);
  expect(valueNames({ transport, missingValues: [] })).toEqual(["workspaceFolder", "MY_PROJECT_DIR", "LEVEL"]);
});

it("hands a command over to be read without its secret values, and puts those back into what came of it", () => {
  const form = { ...emptyForm("program"), name: "Notes", command: "npx", args: "mcp-remote\nhttps://x.example/mcp", pairs: [newPair({ name: "TEAM", value: "garden" }), newPair({ name: "HDR", value: "Bearer abc", secret: true })] };
  expect(JSON.parse(commandAsConfig(form))).toEqual({ mcpServers: { Notes: { command: "npx", args: ["mcp-remote", "https://x.example/mcp"], env: { TEAM: "garden", HDR: "" } } } });
  const want = (name: string) => ({ name, title: name, help: "", secret: false, required: true, initial: "" });
  const draft = { name: "Notes", transport: { type: "remote" as const, url: "https://x.example/mcp", headers: { "X-Note": "${HDR}" }, secretHeaders: [], clientId: "" }, wanted: [want("HDR"), want("constructor")], bundleId: null, description: "", warnings: [] };
  expect(withFormValues(draft, form).wanted).toEqual([{ ...want("HDR"), secret: true, initial: "Bearer abc" }, want("constructor")]);
});

it("asks an account for its password alone, names its servers, and never offers to edit it", () => {
  const place = { url: "https://dav.example.com/cal/" };
  const transport = { type: "account" as const, provider: "own", user: "${NAME}", mail: { imap: "imap.example.com:993", smtp: null, smtpSecurity: "tls" as const, from: "" }, calendar: place, contacts: place, files: null, certificate: null };
  expect(valueNames({ transport, missingValues: [] })).toEqual(["password"]);
  expect(whereItRuns(transport)).toBe("imap.example.com:993, dav.example.com:443");
  expect(isEditable({ transport } as Connector)).toBe(false);
});

it("asks for the address of a calendar that is only a link, and for a password only where one is used", () => {
  const link = { url: "https://calendar.example.com/", link: true as const };
  const transport = { type: "account" as const, provider: "own", user: "", mail: null, calendar: link, contacts: null, files: null, certificate: null };
  expect(valueNames({ transport, missingValues: [] })).toEqual(["calendar_link"]);
  expect(valueNames({ transport: { ...transport, files: { url: "https://files.example.com/" } }, missingValues: [] })).toEqual(["password", "calendar_link"]);
});
