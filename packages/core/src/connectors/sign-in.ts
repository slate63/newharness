import { randomBytes } from "node:crypto";
import { type OAuthClientInformationMixed, type OAuthClientMetadata, type OAuthClientProvider, type OAuthDiscoveryState, type OAuthTokens, selectClientAuthMethod, UnauthorizedError } from "@modelcontextprotocol/client";
import { isPrivateHost } from "../address/reach.ts";
import { UserError } from "../errors.ts";
import type { SecretStore } from "../storage/secrets.ts";

/** Where a service sends the browser when it cannot send it here. Nothing listens there: the person copies the address. It never changes, because some services compare it exactly. */
export const pasteReturn = "http://localhost:47813/return";
/** `itself` when the service sends the browser back to this server, `paste` when the person brings the address. */
export type WayBack = "itself" | "paste";
export const returnAddress = (origin: string, way: WayBack): string => (way === "paste" ? pasteReturn : `${origin}/api/connector-return`);
/** Services take a way back over https or to the person's own computer, and one at home that has https takes any at home. */
export function wayBack(origin: string, signInServer: string | undefined): WayBack {
  const { protocol, hostname } = new URL(origin);
  if (protocol === "https:" || hostname === "localhost") return "itself";
  const service = signInServer !== undefined && URL.canParse(signInServer) ? new URL(signInServer) : undefined;
  return service?.protocol === "https:" && isPrivateHost(service.hostname) ? "itself" : "paste";
}
/** Reads what a person pasted: the whole address, or what follows its question mark. */
export function readReturn(address: string): URLSearchParams {
  const query = new URLSearchParams(address.replace(/\s+/g, "").replace(/^[^?=&]*\?/, "").replace(/#.*$/, ""));
  // The address of the service's own page has a state too. Only the one after it says how it went.
  if (!query.get("state") || !(query.get("code") || query.get("error"))) throw new UserError("invalid", `That is not the address from the sign-in. It starts with ${pasteReturn}.`);
  return query;
}

/** What this server says about itself to a service it signs in to. */
export const clientMetadata = (redirectUrl: string) => ({ client_name: "NewHarness", redirect_uris: [redirectUrl], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", application_type: new URL(redirectUrl).hostname === "localhost" ? "native" : "web" });
/** Where a service can read that by itself, if it can reach this server. */
export const documentAddress = (origin: string): string => `${origin}/oauth-client.json`;

/** Whether nobody on the way can read what is sent there. */
const isUnreadable = ({ protocol, hostname }: URL): boolean => protocol === "https:" || /^(?:(?:.+\.)?localhost|127\.0\.0\.1|\[::1\])$/.test(hostname);
/** Whether a code would travel unencrypted to another machine. The library refuses that too, but only once the person has agreed on the service's page. */
export function sendsCodeInTheClear(discovery: OAuthDiscoveryState | undefined): boolean {
  if (!discovery) return false;
  return !isUnreadable(new URL(discovery.authorizationServerMetadata?.token_endpoint ?? new URL("/token", discovery.authorizationServerUrl)));
}

const keepsSignedIn = "offline_access";
/** Names of permissions in what a service sent: one word each, in the characters the standard allows. Anything else is left out. */
export const scopeNames = (text: string | string[] | null | undefined): string[] => [...new Set([text ?? []].flat().flatMap((part) => part.split(" ")))].filter((name) => /^[\x21\x23-\x5b\x5d-\x7e]{1,300}$/.test(name) && name !== keepsSignedIn);

/** A sign-in that a person starts. */
export type SignInStart = {
  redirectUrl: string; /** Where the browser is. */ origin: string;
  /** What this server says about itself, at an address that anybody can read. */
  document?: string | undefined;
  /** What the app registered as for another sign-in under way. */
  client?: OAuthClientInformationMixed | undefined;
};
type Kept = { client?: OAuthClientInformationMixed | undefined; tokens?: OAuthTokens | undefined; discovery?: OAuthDiscoveryState | undefined };

/**
 * Keeps one person's sign-in to one connector in their secret store. Nothing of it is ever sent to the browser or the model.
 * With `start` it is a sign-in under way: that one lives in memory, where no other connection can change it, and is stored whole once it
 * succeeds. The sign-in before stays in use until then. Without `start` it uses what is stored, and never registers the app.
 * Once `isSame` says no, the connector has another address: what is stored then is for that one, and is neither read nor changed here.
 */
export class ConnectorSignIn implements OAuthClientProvider {
  readonly redirectUrl: string;
  /** Where the browser must go, once the library has worked it out. */
  address: URL | undefined;
  readonly stateValue = randomBytes(24).toString("base64url");
  /** The library's warnings go to the console otherwise, and quote what a service answered. */
  readonly sdkLogger = {};
  readonly #secrets: SecretStore;
  readonly #owner: string;
  readonly #name: string;
  readonly #clientId: string;
  readonly #clientSecret: string | undefined;
  readonly #start: SignInStart | undefined;
  readonly #extras: Record<string, string>;
  readonly #isSame: () => boolean;
  /** The sign-in under way. */
  readonly #own: Kept | undefined;
  #verifier = "";
  /** The token this connection works with. */
  #inUse: string | undefined;

  constructor(options: { secrets: SecretStore; owner: string; connectorId: string; clientId: string; clientSecret?: string | undefined; start?: SignInStart | undefined; isSame?: () => boolean; /** What the sign-in address gets on top. An empty text takes away what the library put there. */ extras?: Record<string, string> | undefined }) {
    this.#secrets = options.secrets;
    this.#owner = options.owner;
    this.#name = `connector:${options.connectorId}:sign-in`;
    this.#clientId = options.clientId;
    this.#clientSecret = options.clientSecret;
    this.#start = options.start;
    this.#extras = options.extras ?? {};
    this.#isSame = options.isSame ?? (() => true);
    this.redirectUrl = options.start?.redirectUrl ?? pasteReturn;
    if (!options.start) return;
    const { client, discovery } = this.#read();
    // One registered with another way back would be refused by the service.
    const fits = [options.start.client, client].find((each) => each && "redirect_uris" in each && Array.isArray(each.redirect_uris) && each.redirect_uris.map(String).includes(this.redirectUrl));
    this.#own = { client: fits, discovery };
  }
  #read(): Kept { return this.#isSame() ? (JSON.parse(this.#secrets.get(this.#owner, this.#name) ?? "{}") as Kept) : {}; }
  #store(all: Kept): void { if (this.#isSame()) this.#secrets.set(this.#owner, this.#name, JSON.stringify(all)); }
  #write(change: Kept): void { this.#store({ ...this.#read(), ...change }); }
  /** Whether what is stored is still what this connection works with, and not a newer sign-in. */
  #isCurrent(): boolean { return this.#isSame() && this.#read().tokens?.access_token === this.#inUse; }

  /** Used instead of registering, by a service that offers no registration. */
  get clientMetadataUrl(): string { const about = this.discoveryState()?.authorizationServerMetadata; return (about && !about.registration_endpoint && this.#start?.document) || ""; }
  get clientMetadata(): OAuthClientMetadata { return clientMetadata(this.redirectUrl) as OAuthClientMetadata; }
  clientInformation(): OAuthClientInformationMixed | undefined {
    if (!this.#clientId) {
      const client = this.registered;
      if (client || this.#own) return client;
    } else {
      // The address that was used at the sign-in counts for renewing it, wherever the person is now.
      const id = this.#start ? this.#clientId.replaceAll("{origin}", this.#start.origin) : this.#clientId.includes("{origin}") ? this.#read().client?.client_id : this.#clientId;
      if (id) return { client_id: id, ...(this.#clientSecret && { client_secret: this.#clientSecret }) };
    }
    throw new UnauthorizedError("Nobody has signed in yet.");
  }
  /** What the app is registered as, for a service where it registered itself. */
  get registered(): OAuthClientInformationMixed | undefined { return (this.#own ?? this.#read()).client; }
  saveClientInformation(client: OAuthClientInformationMixed): void {
    if (this.#clientId) return;
    if (this.#own) this.#own.client = client; else this.#write({ client });
  }
  tokens(): OAuthTokens | undefined {
    if (this.#own) return this.#own.tokens;
    const { tokens } = this.#read();
    this.#inUse = tokens?.access_token;
    return tokens;
  }
  saveTokens(tokens: OAuthTokens): void {
    if (this.#own) {
      this.#own.tokens = tokens;
      // The secret of a client is stored once, among the values.
      const client = this.#clientId ? { client_id: this.clientInformation()?.client_id ?? "" } : this.#own.client;
      this.#store({ client, tokens, discovery: this.#own.discovery });
    } else if (this.#isCurrent()) {
      this.#write({ tokens });
      this.#inUse = tokens.access_token;
    }
  }
  /** What the service said it granted, when it said so. */
  get granted(): string[] { return scopeNames(this.#read().tokens?.scope); }
  /** Whether what is stored counts for one address of the service and not for the whole host. */
  get isForOneAddress(): boolean {
    const resource = this.#read().discovery?.resourceMetadata?.resource;
    if (resource === undefined) return false;
    const { pathname, search } = URL.canParse(resource) ? new URL(resource) : { pathname: "", search: "" };
    return pathname + search !== "/";
  }
  /** Every permission the service lists as its own. */
  get offered(): string[] { return scopeNames(this.discoveryState()?.resourceMetadata?.scopes_supported); }
  /** What the address asks for now. */
  get asked(): string[] { return scopeNames(this.address?.searchParams.get("scope")); }
  /** The library asks for all a service lists and takes no other wish, so the address is changed after it. None at all lets the service decide. */
  askFor(scopes: string[]): void {
    const query = this.address?.searchParams;
    if (!scopes.length) return query?.delete("scope");
    const staying = query?.get("scope")?.split(" ").includes(keepsSignedIn) ? [keepsSignedIn] : [];
    query?.set("scope", [...new Set([...scopes, ...staying])].join(" "));
  }
  state(): string { return this.stateValue; }
  saveCodeVerifier(verifier: string): void { if (this.#own) this.#verifier = verifier; }
  codeVerifier(): string { return this.#verifier; }
  saveDiscoveryState(discovery: OAuthDiscoveryState): void { if (this.#own) this.#own.discovery = discovery; else this.#write({ discovery }); }
  discoveryState(): OAuthDiscoveryState | undefined { return (this.#own ?? this.#read()).discovery; }
  redirectToAuthorization(address: URL): void {
    if (!this.#own) return;
    for (const [name, value] of Object.entries(this.#extras)) if (value) address.searchParams.set(name, value); else address.searchParams.delete(name);
    this.address = address;
  }
  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    if (this.#own) {
      // The service no longer knows the app, so the next sign-in registers it anew.
      if (scope === "client" && !this.#clientId && this.#read().client?.client_id === this.#own.client?.client_id) this.#write({ client: undefined });
    } else if (scope === "discovery") this.#write({ discovery: undefined });
    else if (scope !== "verifier" && this.#isCurrent()) { if (scope === "all") this.forget(); else this.#write({ [scope]: undefined }); }
  }
  /**
   * What to send so that the service ends this access (RFC 7009): one request for each token, the one that renews first. Undefined when there
   * is no access, and null when the service has no address for it that a token can be sent to.
   */
  ending(): { address: URL; requests: { headers: Record<string, string>; body: string }[] } | null | undefined {
    const { tokens, discovery } = this.#read();
    if (!tokens) return undefined;
    const about = discovery?.authorizationServerMetadata as { revocation_endpoint?: unknown; revocation_endpoint_auth_methods_supported?: string[]; token_endpoint_auth_methods_supported?: string[] } | undefined;
    const address = typeof about?.revocation_endpoint === "string" && URL.canParse(about.revocation_endpoint) ? new URL(about.revocation_endpoint) : undefined;
    if (!about || !address || !isUnreadable(address)) return null;
    let client: OAuthClientInformationMixed | undefined;
    try { client = this.clientInformation(); } catch { /* It is not known any more. */ }
    if (!client) return null;
    const { client_id: id, client_secret: secret } = client;
    const way = selectClientAuthMethod(client, about.revocation_endpoint_auth_methods_supported ?? about.token_endpoint_auth_methods_supported ?? []);
    const requests = ([["refresh_token", tokens.refresh_token], ["access_token", tokens.access_token]] as const).flatMap(([hint, token]) => {
      if (!token) return [];
      const form = new URLSearchParams({ token, token_type_hint: hint });
      const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
      if (way === "client_secret_basic") headers.authorization = `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`;
      else { form.set("client_id", id); if (way === "client_secret_post" && secret) form.set("client_secret", secret); }
      return [{ headers, body: form.toString() }];
    });
    return { address, requests };
  }
  forget(): void { this.#secrets.delete(this.#owner, this.#name); }
}
