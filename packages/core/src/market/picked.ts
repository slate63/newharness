import type { ConnectorDraft, PickedServer, ServerTransport } from "@newharness/protocol";
import { looksSecret } from "../connectors/config.ts";

type Program = Extract<ServerTransport, { type: "program" }>;
type Wish = { name: string; title: string; help: string };
/** `owner/name` at GitHub, the package its authors publish and one exact version of it, and what it needs. */
type Project = {
  name: string; summary: string; repository: string; licence: string; version: string; category: PickedServer["category"]; hosts: string[]; notes: string[];
  package: string; from: "npm" | "pypi"; args?: string[]; environment?: Record<string, string>; wanted?: Wish[];
};

const read = "2026-12-25";
const yourHost = "When you are asked which hosts it may reach, enter that of your own server too. One in your home network must also be on the administrator's list of private addresses.";

/** Each is a project of others on GitHub. None of it is ours, and we only wrote what it does and what it needs. How to add one stands in docs/development/extending.md. */
const picks: Project[] = [
  {
    name: "Free Search", summary: "Searches the web and scholarly sources and reads pages and documents, without a key", category: "reference",
    repository: "sweetcornna/free-search-mcp", licence: "MIT", from: "pypi", package: "free-search-mcp", version: "1.0.1",
    // It does not look for the usual names of the way out, only for its own. The list of withdrawn papers would be 70 MB.
    environment: { SEARCH_MCP_PROXY: "http://127.0.0.1:3128", SEARCH_MCP_OFFLINE_SYNC: "false" },
    hosts: ["html.duckduckgo.com", "www.bing.com", "search.yahoo.co.jp", "search.seznam.cz", "search.yahoo.com", "news.google.com", "en.wikipedia.org", "api.openalex.org", "api.crossref.org", "export.arxiv.org", "arxiv.org"],
    notes: ["It knows several hundred sources and can read any page, but reaches only the hosts you allow. The proposed ones cover its usual search engines and a few scholarly sources.", "It can run small scripts that the assistant writes. They run inside this program and cannot leave its sandbox."],
  },
  {
    name: "SearXNG", summary: "Searches the web through your own SearXNG server", category: "reference",
    repository: "ihor-sokoliuk/mcp-searxng", licence: "MIT", from: "npm", package: "mcp-searxng", version: "2.15.0",
    environment: { SEARXNG_URL: "${SEARXNG_URL}" }, wanted: [{ name: "SEARXNG_URL", title: "Address of your SearXNG", help: "Such as https://search.example.org." }],
    hosts: [], notes: [yourHost],
  },
  {
    name: "Brave Search", summary: "Searches the web, news, pictures and videos with Brave", category: "reference",
    repository: "brave/brave-search-mcp-server", licence: "MIT", from: "npm", package: "@brave/brave-search-mcp-server", version: "2.2.0", args: ["--transport", "stdio"],
    wanted: [{ name: "BRAVE_API_KEY", title: "API key", help: "From your account for the Brave Search API." }],
    hosts: ["api.search.brave.com"], notes: [],
  },
  {
    name: "arXiv", summary: "Finds papers on arXiv and reads them", category: "reference",
    repository: "blazickjp/arxiv-mcp-server", licence: "Apache-2.0", from: "pypi", package: "arxiv-mcp-server", version: "0.8.2",
    hosts: ["arxiv.org", "export.arxiv.org", "api.semanticscholar.org"], notes: ["It keeps the papers it fetches in its own folder.", "Semantic Scholar is asked only for which papers cite one another."],
  },
  {
    name: "Wikipedia", summary: "Searches Wikipedia and reads its articles", category: "reference",
    repository: "Rudra-ravi/wikipedia-mcp", licence: "MIT", from: "pypi", package: "wikipedia-mcp", version: "2.0.1",
    hosts: ["en.wikipedia.org"], notes: ["For another language, add --language and its letters to the arguments, such as de, and allow de.wikipedia.org."],
  },
  {
    name: "PubMed", summary: "Finds medical papers in PubMed and Europe PMC and reads those that are free", category: "reference",
    repository: "cyanheads/pubmed-mcp-server", licence: "Apache-2.0", from: "npm", package: "@cyanheads/pubmed-mcp-server", version: "2.12.9",
    environment: { MCP_TRANSPORT_TYPE: "stdio", DO_NOT_TRACK: "1" },
    hosts: ["eutils.ncbi.nlm.nih.gov", "pmc.ncbi.nlm.nih.gov", "www.ebi.ac.uk", "icite.od.nih.gov", "api.openalex.org"], notes: [],
  },
  {
    name: "Zotero", summary: "Searches and reads your Zotero library", category: "notes",
    repository: "54yyyu/zotero-mcp", licence: "MIT AND AGPL-3.0-or-later", from: "pypi", package: "zotero-mcp-server", version: "0.18.0", args: ["serve"],
    environment: { ZOTERO_LOCAL: "false", ZOTERO_LIBRARY_ID: "${ZOTERO_LIBRARY_ID}" },
    wanted: [{ name: "ZOTERO_LIBRARY_ID", title: "User ID", help: "A number. At zotero.org it stands in your settings, on the page for API keys." }, { name: "ZOTERO_API_KEY", title: "API key", help: "Made on the same page. One that may only read is enough for reading." }],
    hosts: ["api.zotero.org"], notes: ["It works with the library at zotero.org, not with the program on your computer."],
  },
  {
    name: "Paperless-ngx", summary: "Finds and sorts documents in your own Paperless-ngx", category: "files",
    repository: "baruchiro/paperless-mcp", licence: "ISC", from: "npm", package: "@baruchiro/paperless-mcp", version: "2.3.1",
    environment: { PAPERLESS_URL: "${PAPERLESS_URL}" }, wanted: [{ name: "PAPERLESS_URL", title: "Address of your Paperless-ngx", help: "Such as http://paperless.home:8000." }, { name: "PAPERLESS_API_KEY", title: "API token", help: "In Paperless-ngx it stands in your profile." }],
    hosts: [], notes: [yourHost],
  },
  {
    name: "n8n", summary: "Looks up the building blocks of n8n and checks workflows for it", category: "work",
    repository: "czlonkowski/n8n-mcp", licence: "MIT", from: "npm", package: "n8n-mcp", version: "2.109.0",
    environment: { MCP_MODE: "stdio", LOG_LEVEL: "error", DISABLE_CONSOLE_OUTPUT: "true", N8N_MCP_TELEMETRY_DISABLED: "true" },
    hosts: [], notes: ["It needs no network, because it brings its reference along, about 95 MB. It does not change workflows in your n8n this way."],
  },
  {
    name: "Grafana", summary: "Reads dashboards, metrics, logs and alerts of your Grafana, and can change them", category: "code",
    repository: "grafana/mcp-grafana", licence: "Apache-2.0", from: "pypi", package: "mcp-grafana", version: "2.10.0",
    environment: { GRAFANA_URL: "${GRAFANA_URL}", GRAFANA_USAGE_STATS: "disabled" }, wanted: [{ name: "GRAFANA_URL", title: "Address of your Grafana", help: "Such as https://grafana.example.org." }, { name: "GRAFANA_SERVICE_ACCOUNT_TOKEN", title: "Service account token", help: "In Grafana, make a service account with only the rights you want to give, and a token for it." }],
    hosts: [], notes: [yourHost],
  },
  {
    name: "Figma", summary: "Reads the layout of Figma files, to build pages from them", category: "work",
    repository: "GLips/Figma-Context-MCP", licence: "MIT", from: "npm", package: "figma-developer-mcp", version: "0.13.3", args: ["--stdio"],
    environment: { FRAMELINK_TELEMETRY: "off" }, wanted: [{ name: "FIGMA_API_KEY", title: "Personal access token", help: "In Figma, open Settings, Security. One that may only read is enough." }],
    hosts: ["api.figma.com"], notes: ["It is not from Figma."],
  },
];

function entryOf({ name, summary, repository, licence, version, category, hosts, notes, from, package: called, args = [], environment = {}, wanted = [] }: Project): PickedServer {
  const transport: Program = {
    type: "program", ...(from === "npm" ? { command: "npx", args: ["-y", `${called}@${version}`, ...args] } : { command: "uvx", args: [`${called}==${version}`, ...args] }),
    environment, secretEnvironment: wanted.flatMap((each) => (Object.hasOwn(environment, each.name) ? [] : [each.name])),
  };
  const draft: ConnectorDraft = { name, transport, wanted: wanted.map((each) => ({ ...each, secret: looksSecret(each.name), required: true, initial: "" })), bundleId: null, description: "", warnings: [] };
  return {
    id: repository, title: name, summary, publisher: repository.split("/")[0] as string, repository: `https://github.com/${repository}`, site: "", licence, version, runs: "program",
    hosts, notes, drafts: [draft], problem: "", category, read, checked: "",
  };
}
/** The list that ships with the app. Showing it contacts nobody. */
export const pickedServers: readonly PickedServer[] = picks.map(entryOf);

const packageOf = (word: string): string => word.replace(/(?<=.)(?:@|==).*$/, "");
/** The hosts that a program on the list is known to need, whichever version of it somebody saved. */
export function suggestedHosts({ command, args }: Pick<Program, "command" | "args">): string[] {
  const named = args.filter((word) => !word.startsWith("-"))[0];
  const found = named === undefined ? undefined : pickedServers.find(({ drafts: [draft] }) => draft?.transport.type === "program" && draft.transport.command === command && draft.transport.args.some((word) => !word.startsWith("-") && packageOf(word) === packageOf(named)));
  return found ? [...found.hosts] : [];
}
