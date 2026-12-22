import { randomBytes } from "node:crypto";
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthClientProvider, OAuthDiscoveryState, OAuthTokens } from "@modelcontextprotocol/client";
import type { SecretStore } from "../storage/secrets.ts";

/** What this server says about itself to a service it signs in to. */
export const clientMetadata = (origin: string) => ({ client_name: "NewHarness", redirect_uris: [`${origin}/api/connector-return`], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", application_type: "web" });
/** Where a service can read that by itself. Only a server with a public https address has such a place; others register, or use an ID typed by hand. */
export const clientMetadataAddress = (origin: string): string | undefined => { const url = new URL(origin); return url.protocol === "https:" && url.hostname !== "localhost" ? `${origin}/oauth-client.json` : undefined; };

const keepsSignedIn = "offline_access";
/** Names of permissions in what a service sent: one word each, in the characters the standard allows. Anything else is left out. */
export const scopeNames = (text: string | string[] | null | undefined): string[] => [...new Set([text ?? []].flat().flatMap((part) => part.split(" ")))].filter((name) => /^[\x21\x23-\x5b\x5d-\x7e]{1,300}$/.test(name) && name !== keepsSignedIn);

/** Keeps one person's sign-in to one connector in their secret store. Nothing of it is ever sent to the browser or the model. */
export class ConnectorSignIn implements OAuthClientProvider {
  readonly redirectUrl: string;
  /** Where the browser must go, once the library has worked it out. */
  address: URL | undefined;
  readonly stateValue = randomBytes(24).toString("base64url");
  readonly #secrets: SecretStore;
  readonly #owner: string;
  readonly #name: string;
  readonly #clientId: string;
  readonly #interactive: boolean;
  readonly #origin: string;
  /** A new sign-in starts without the tokens of the one before, which stays until this one succeeds. */
  #hasTokens: boolean;
  /** Used instead of registering, by services that support it. */
  clientMetadataUrl?: string;

  constructor(options: { secrets: SecretStore; owner: string; connectorId: string; clientId: string; origin: string; interactive: boolean }) {
    this.#secrets = options.secrets;
    this.#owner = options.owner;
    this.#name = `connector:${options.connectorId}:sign-in`;
    this.#clientId = options.clientId;
    this.#interactive = options.interactive;
    this.#hasTokens = !options.interactive;
    this.#origin = options.origin;
    const published = clientMetadataAddress(options.origin);
    if (published) this.clientMetadataUrl = published;
    this.redirectUrl = `${options.origin}/api/connector-return`;
  }
  #read(): { client?: OAuthClientInformationMixed; tokens?: OAuthTokens; verifier?: string; discovery?: OAuthDiscoveryState } { return JSON.parse(this.#secrets.get(this.#owner, this.#name) ?? "{}") as never; }
  #write(change: object): void { this.#secrets.set(this.#owner, this.#name, JSON.stringify({ ...this.#read(), ...change })); }

  get clientMetadata(): OAuthClientMetadata {
    return clientMetadata(this.#origin) as OAuthClientMetadata;
  }
  clientInformation(): OAuthClientInformationMixed | undefined {
    if (this.#clientId) return { client_id: this.#clientId };
    const { client } = this.#read();
    // It was registered from another address of this server, so the service would refuse to send the browser back to this one.
    const returns = client && "redirect_uris" in client ? client.redirect_uris : undefined;
    return this.#interactive && returns && !returns.map(String).includes(this.redirectUrl) ? undefined : client;
  }
  saveClientInformation(client: OAuthClientInformationMixed): void { this.#write({ client }); }
  tokens(): OAuthTokens | undefined { return this.#hasTokens ? this.#read().tokens : undefined; }
  saveTokens(tokens: OAuthTokens): void { this.#write({ tokens }); this.#hasTokens = true; }
  /** What the service said it granted, when it said so. */
  get granted(): string[] { return scopeNames(this.#read().tokens?.scope); }
  /** Every permission the service lists as its own. */
  get offered(): string[] { return scopeNames(this.#read().discovery?.resourceMetadata?.scopes_supported); }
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
  saveCodeVerifier(verifier: string): void { this.#write({ verifier }); }
  codeVerifier(): string { return this.#read().verifier ?? ""; }
  saveDiscoveryState(discovery: OAuthDiscoveryState): void { this.#write({ discovery }); }
  discoveryState(): OAuthDiscoveryState | undefined { return this.#read().discovery; }
  redirectToAuthorization(address: URL): void { if (this.#interactive) this.address = address; }
  invalidateCredentials(scope: "all" | "client" | "tokens" | "verifier" | "discovery"): void {
    if (scope === "all") this.#secrets.delete(this.#owner, this.#name); else this.#write({ [scope]: undefined });
  }
  forget(): void { this.#secrets.delete(this.#owner, this.#name); }
}
