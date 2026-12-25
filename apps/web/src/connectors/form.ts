import { accountHosts, type Connector, type ConnectorDraft, type ConnectorTransport, type Params, type ServerTransport } from "@newharness/protocol";

/** A connector somebody added, so not the one that is part of this app. */
export type AddedConnector = Connector & { transport: ConnectorTransport };
/** One that was described by hand, so that it can be changed by hand. An account is added from the list and then only gets another password. */
export type EditableConnector = Connector & { transport: ServerTransport };
export const isEditable = (connector: Connector): connector is EditableConnector => connector.transport.type === "program" || connector.transport.type === "remote";
export const isAdded = (connector: Connector): connector is AddedConnector => connector.transport.type !== "built-in";

/** Pure work on connectors: turning what a person fills in into a definition, and back. */

/** One environment variable or header. A saved secret is never sent back, so only the fact that it exists is known. */
export type NamedValue = { key: number; name: string; value: string; secret: boolean; saved: boolean };
export type ConnectorForm = { type: ServerTransport["type"]; name: string; command: string; args: string; url: string; clientId: string; /** Whether the client ID has a secret, and a new one if it was typed. */ hasSecret: boolean; secret: string; secretSaved: boolean; pairs: NamedValue[]; /** Not shown in the form, only carried through it. */ scopes?: string[] };
export const emptyForm = (type: ConnectorForm["type"]): ConnectorForm => ({ type, name: "", command: "", args: "", url: type === "remote" ? "https://" : "", clientId: "", hasSecret: false, secret: "", secretSaved: false, pairs: [] });
/** The name under which the server keeps the secret of a client ID. */
export const appSecret = "client_secret";

let nextKey = 1;
export const newPair = (change: Partial<NamedValue> = {}): NamedValue => ({ key: nextKey++, name: "", value: "", secret: false, saved: false, ...change });

export function formOf(name: string, transport: ServerTransport): ConnectorForm {
  const [plain, secret] = transport.type === "program" ? [transport.environment, transport.secretEnvironment] : [transport.headers, transport.secretHeaders];
  const pairs = [...Object.entries(plain).map(([each, value]) => newPair({ name: each, value })), ...secret.map((each) => newPair({ name: each, secret: true, saved: true }))];
  const blank = emptyForm(transport.type);
  return transport.type === "program" ? { ...blank, name, command: transport.command, args: transport.args.join("\n"), pairs } : { ...blank, name, url: transport.url, clientId: transport.clientId, hasSecret: transport.clientSecret === true, secretSaved: transport.clientSecret === true, pairs, ...(transport.scopes && { scopes: transport.scopes }) };
}

/** Secret values travel beside the definition, so the definition itself can always be shown. */
export function readForm(form: ConnectorForm): { transport: ServerTransport; values: Record<string, string> } {
  const pairs = form.pairs.map((pair) => ({ ...pair, name: pair.name.trim() })).filter((pair) => pair.name !== "");
  const plain = Object.fromEntries(pairs.filter((pair) => !pair.secret).map((pair) => [pair.name, pair.value]));
  const secret = pairs.filter((pair) => pair.secret);
  const names = secret.map((pair) => pair.name);
  const values = Object.fromEntries(secret.filter((pair) => pair.value !== "").map((pair) => [pair.name, pair.value]));
  if (form.type === "remote") {
    if (form.hasSecret && form.secret !== "") values[appSecret] = form.secret;
    return { transport: { type: "remote", url: form.url.trim(), headers: plain, secretHeaders: names, clientId: form.clientId.trim(), ...(form.hasSecret && { clientSecret: true }), ...(form.scopes && { scopes: form.scopes }) }, values };
  }
  const args = form.args.split("\n").map((line) => line.replace(/\r$/, "")).filter((line) => line.trim() !== "");
  return { transport: { type: "program", command: form.command.trim(), args, environment: plain, secretEnvironment: names }, values };
}

/** A command as a config file would name it, so that it is read the same way. Secret values stay in the browser. */
export function commandAsConfig(form: ConnectorForm): string {
  const { transport } = readForm(form);
  if (transport.type !== "program") return "{}";
  const { command, args, environment, secretEnvironment } = transport;
  return JSON.stringify({ mcpServers: { [form.name.trim()]: { command, args, env: { ...environment, ...Object.fromEntries(secretEnvironment.map((name) => [name, ""])) } } } });
}
/** What came of it, with the secret values that were typed. */
export function withFormValues(draft: ConnectorDraft, form: ConnectorForm): ConnectorDraft {
  const { values } = readForm(form);
  return { ...draft, wanted: draft.wanted.map((want) => (Object.hasOwn(values, want.name) ? { ...want, secret: true, initial: values[want.name] ?? "" } : want)) };
}

const signInTime = 15 * 60_000;
/** When a sign-in ends by this browser's clock. A clock that differs a lot from the server's must neither end it at once nor promise more time than there is. */
export function signInEnd(expiresAt: string, now: number): number {
  const left = Date.parse(expiresAt) - now;
  return now + (left > 0 && left < signInTime ? left : signInTime);
}

export const isWebAddress = (address: string): boolean => URL.canParse(address) && /^https?:$/.test(new URL(address).protocol);
export const nameIsValid = (name: string): boolean => /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,59}$/.test(name);

/** The name under which the server keeps the password of an account. */
export const accountPassword = "password";
/** The same for the secret address of a calendar that is only a link. */
export const calendarLink = "calendar_link";
/** Every value a person may give for a saved connector: its secrets, and what `${NAME}` stands for in its definition. */
export function valueNames({ transport, missingValues, workspaceId }: Pick<Connector, "transport" | "missingValues" | "workspaceId">): string[] {
  if (transport.type === "built-in") return [];
  if (transport.type === "account") {
    const { mail, calendar, contacts, files } = transport;
    return [...(mail || contacts || files || (calendar && !calendar.link) ? [accountPassword] : []), ...(calendar?.link ? [calendarLink] : [])];
  }
  const texts = transport.type === "program" ? [transport.command, ...transport.args, ...Object.values(transport.environment)] : [transport.url, ...Object.values(transport.headers)];
  const secrets = transport.type === "program" ? transport.secretEnvironment : transport.secretHeaders;
  const inside = texts.flatMap((text) => [...text.matchAll(/\$\{([A-Za-z_]\w*)(?::-[^}]*)?\}/g)].map((match) => match[1] ?? ""));
  // The server fills in the path of a workspace by itself, and only for the servers of its file.
  const isPath = (name: string): boolean => Boolean(workspaceId) && (name === "workspaceFolder" || name.endsWith("PROJECT_DIR"));
  return [...new Set([...missingValues, ...secrets, ...inside])].filter((name) => name !== "" && !isPath(name));
}

export const draftParams = (draft: ConnectorDraft, name: string, given: Record<string, string>, scope: Connector["scope"], sharedCredential: boolean): Params<"connectors.save"> => ({
  name: name.trim(), scope, transport: draft.transport, bundleId: draft.bundleId, values: Object.fromEntries(Object.entries(given).filter(([, value]) => value !== "")), ...(scope === "shared" && { sharedCredential }),
});

/** Where a connector lives, in a few words: the machine it talks to, or the program it runs. */
export function whereItRuns(transport: ConnectorTransport): string {
  if (transport.type === "program") return [transport.command, ...transport.args].join(" ");
  if (transport.type === "account") return accountHosts(transport).join(", ");
  return URL.canParse(transport.url) ? new URL(transport.url).host : transport.url;
}

/** The one thing that moves a connector on from its state, if a person can do it. */
export type Step = "enable" | "values" | "consent" | "sign-in" | "host" | "restart";
const steps: Partial<Record<Connector["state"], Step>> = { off: "enable", "needs-values": "values", "needs-consent": "consent", "needs-sign-in": "sign-in", "needs-host": "host", failed: "restart" };
/** A program on another computer goes on while it wants a host, so there the wish counts and not the state. */
export const nextStep = ({ state, wantsHost }: Pick<Connector, "state" | "wantsHost">): Step | null => (wantsHost && (state === "ready" || state === "failed") ? "host" : (steps[state] ?? null));

/** Prompts are started like skills, as `/connector:prompt`. Spaces and dots in a connector's name become dashes. */
export const promptCommand = (connector: string, prompt: string): string => `${connector.replace(/[^\w-]+/g, "-")}:${prompt}`;
export const argumentHint = (list: { name: string; required: boolean }[]): string => list.map(({ name, required }) => (required ? `<${name}>` : `[${name}]`)).join(" ");
