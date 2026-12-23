import { accountHosts, type Service } from "@newharness/protocol";

/** Where an account of a provider lives, for services that are spoken to by the usual protocols of mail, calendars and files. */
export type AccountPreset = { imap?: string; smtp?: string; smtpSecurity?: "tls" | "starttls"; calendar?: string; contacts?: string; files?: string; /** Where the servers above send a person on to, beside themselves. */ hosts: string[]; /** Where a secret address of a calendar can lie. */ linkHosts?: string[]; /** Sent mail is filed by the provider itself. */ filesSent?: true; /** The mailbox knows a person by what stands before the @. */ user?: "before-at" };
/** How a service gets a file that one of its tools works with: it names an address, the file is sent there, and the tool is given a reference to it. */
export type Upload = {
  /** The tool the model calls, and the argument that names the file. */
  tool: string; argument: string;
  /** The tool that names the address, and what its arguments for the file are called. */
  start: { tool: string; name: string; bytes: string; mediaType?: string };
  /** Where both stand in the structured result of `start`, as JSON pointers. */
  address: string; reference: string;
  method: "PUT" | "POST"; /** Name of the form field, or null when the body is the file. */ field: string | null;
  /** All that the address may be on, with the port when it is not the usual one. */
  hosts: string[];
  /** The tool that is told when the file has arrived, and its argument for the reference. */
  finish?: { tool: string; reference: string };
};
export type ServiceEntry = Omit<Service, "access" | "blocked" | "quiet"> & {
  access: { id: "read" | "change"; title: string; /** In place of the entry's own. */ address?: string; headers: Record<string, string>; /** What the sign-in asks for. None lets the service or the person decide. */ scopes: string[] }[];
  /** How a key travels: `Authorization: Bearer <key>`, or Basic made of the values `email` and `key`. */
  key?: "bearer" | "basic";
  /** The app is known to the service by the address of this server. */
  clientId?: "{origin}"; clientSecret?: boolean;
  /** Added to the sign-in address. An empty text takes away what would stand there. */
  authorizeExtras?: Record<string, string>;
  /** Names of tools that only look, as somebody saw them after signing in. */
  quietTools: string[]; account?: AccountPreset;
  /** Only what was tried with a real account. */
  uploads?: Upload[];
};
/** The entry that signs in by a page of the person's own server. */
export const nextcloudId = "nextcloud";
type Way = ServiceEntry["ways"][number];
type Access = ServiceEntry["access"][number];

const secret = (name: string, title: string, help = ""): Way["wanted"][number] => ({ name, title, help, secret: true, required: true, initial: "" });
const plain = (name: string, title: string, help = ""): Way["wanted"][number] => ({ ...secret(name, title, help), secret: false });
/** The app registers itself, so there is nothing to prepare. */
const register = (...steps: Way["steps"]): Way => ({ way: "register", steps, wanted: [] });
const ownApp = (...steps: Way["steps"]): Way => ({ way: "own-app", steps, wanted: [plain("client_id", "Client ID"), secret("client_secret", "Client secret")] });
const withKey = (title: string, ...steps: Way["steps"]): Way => ({ way: "key", steps, wanted: [secret("key", title)] });
const read = (scopes: string[] = [], rest: Partial<Access> = {}): Access => ({ id: "read", title: "Read only", headers: {}, scopes, ...rest });
const change = (scopes: string[] = [], rest: Partial<Access> = {}): Access => ({ id: "change", title: "Read and change", headers: {}, scopes, ...rest });
/** Nobody has signed in yet: whoever does fills in the day, and the tools they saw that only look. */
const untried = { kind: "remote" as const, asksAddress: false, shareable: true, manageUrl: "", checked: "", quietTools: [] as string[] };
const sees = (name: string) => `${name} sees what the assistant asks for and what it writes there.`;

const googleScope = (names: string[]) => names.map((name) => `https://www.googleapis.com/auth/${name}`);
/** Google knows no apps that register themselves. A project of the "personal" kind works for the one account that made it. */
function google(id: string, name: string, category: ServiceEntry["category"], host: string, summary: string, reads: string[], changes: string[], look: string[], write: string[], before: Way["steps"] = []): ServiceEntry {
  return {
    ...untried, id, name, category, summary, address: `https://${host}/mcp/v1`, hosts: [host, "accounts.google.com", "oauth2.googleapis.com"], shareable: false, clientSecret: true,
    authorizeExtras: { access_type: "offline", prompt: "consent" },
    ways: [ownApp(
      { text: "Open Google's page for a personal project, signed in with the account you want to connect, and follow it. The client type is Web application.", url: "https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=web&isAgent=true" },
      { text: "Add this address as an authorised redirect URI, exactly as it stands here.", copy: "{return}" },
      ...before,
      { text: "Copy the client ID and the client secret to the fields below. The same two work for all Google services here." },
    )],
    access: [read(googleScope(look)), ...(write.length ? [change(googleScope(write))] : [])], reads, changes, sees: sees("Google"), manageUrl: "https://myaccount.google.com/linkedapps",
  };
}

const optional = (name: string, title: string, help: string, initial = ""): Way["wanted"][number] => ({ ...plain(name, title, help), required: false, initial });
const appPassword = [plain("user", "Mail address"), secret("password", "App password")];
const calendarLink = (help: string): Way["wanted"][number] => ({ ...optional("calendar_link", "Secret address of a calendar", help), secret: true });
/** Spoken to by this server itself. Which tools there are is this app's own to say, so none are named here. */
function account(id: string, name: string, category: ServiceEntry["category"], summary: string, reads: string[], changes: string[], preset: AccountPreset | undefined, way: Omit<Way, "way">, rest: Partial<ServiceEntry> = {}): ServiceEntry {
  const place = (url: string | undefined) => (url === undefined ? null : { url });
  const { imap, smtp, calendar, contacts, files, hosts = [], linkHosts = [] } = preset ?? {};
  const own = accountHosts({ type: "account", provider: id, user: "", certificate: null, mail: imap ? { imap, smtp: smtp ?? null, smtpSecurity: "tls", from: "" } : null, calendar: place(calendar), contacts: place(contacts), files: place(files) });
  return {
    ...untried, id, name, category, summary, kind: "account", address: "", shareable: false, hosts: [...own, ...hosts, ...linkHosts], ways: [{ way: "app-password", ...way }], access: [changes.length ? change() : read()],
    reads, changes, sees: `${name} sees which mails, events and files the assistant looks for and what it writes there.`, ...(preset && { account: preset }), ...rest,
  };
}
const mailChanges = ["drafts", "folders of mails", "sent mails, each after you agreed to it"];

const slackReads = ["search:read.public", "search:read.private", "search:read.mpim", "search:read.im", "search:read.files", "search:read.users", "files:read", "emoji:read", "channels:history", "groups:history", "mpim:history", "im:history", "reactions:read", "pins:read", "canvases:read", "users:read", "users:read.email", "channels:read", "groups:read", "mpim:read", "im:read", "lists:read", "todos:read"];
const slackChanges = ["chat:write", "channels:write", "groups:write", "im:write", "mpim:write", "reactions:write", "pins:write", "canvases:write", "lists:write", "todos:write", "files:write"];
const dropboxReads = ["account_info.read", "files.metadata.read", "files.content.read", "sharing.read", "file_requests.read"];
const dropboxChanges = ["files.content.write", "sharing.write", "file_requests.write"];
const atlassianReads = ["read:me", "read:account", "read:jira:agent-interface", "search:jira:agent-interface", "read:confluence:agent-interface", "search:confluence:agent-interface", "read:trello:agent-interface"];
const atlassianChanges = ["write:jira:agent-interface", "write:confluence:agent-interface", "write:trello:agent-interface"];
const airtableReads = ["data.records:read", "schema.bases:read", "data.recordComments:read", "workspacesAndBases:read"];

/**
 * Services that can be added without knowing anything about them. Each address, permission and step was read in the service's own
 * documentation, or in what its sign-in says about itself. `hosts` is all that a sign-in and the work after it need, as
 * `scripts/check-services.ts` prints it. Entries are code: whoever changes one is trusted with where people's keys go.
 */
export const services: ServiceEntry[] = [
  google("gmail", "Gmail", "mail", "gmailmcp.googleapis.com", "Mail at Google", ["mail", "labels", "drafts"], ["drafts", "labels"], ["gmail.readonly"], ["gmail.readonly", "gmail.compose", "gmail.modify"]),
  account("icloud", "iCloud", "mail", "Mail, calendars and contacts at Apple", ["mail", "calendars", "contacts"], [...mailChanges, "events"],
    { imap: "imap.mail.me.com:993", smtp: "smtp.mail.me.com:587", smtpSecurity: "starttls", user: "before-at", calendar: "https://caldav.icloud.com/", contacts: "https://contacts.icloud.com/", hosts: ["*.icloud.com:443"] },
    {
      steps: [{ text: "Open your Apple account. Two-factor authentication has to be on there.", url: "https://account.apple.com" }, { text: "Under Sign-In and Security, make an app-specific password with this name.", copy: "NewHarness" }, { text: "Paste it below." }],
      wanted: [plain("user", "iCloud Mail address", "The one that ends in @icloud.com, @me.com or @mac.com."), secret("password", "App-specific password")],
    }, { sees: "Apple sees which mails, events and contacts the assistant looks for and what it writes there.", manageUrl: "https://account.apple.com" }),
  account("gmail-account", "Gmail with an app password", "mail", "Mail at Google without an app of your own, and one calendar to read", ["mail", "one calendar"], mailChanges,
    { imap: "imap.gmail.com:993", smtp: "smtp.gmail.com:465", smtpSecurity: "tls", hosts: [], linkHosts: ["calendar.google.com:443"], filesSent: true },
    {
      steps: [{ text: "2-Step Verification has to be on in your Google account. Most accounts of a company or school do not allow app passwords." }, { text: "Make an app password with this name.", url: "https://myaccount.google.com/apppasswords", copy: "NewHarness" }, { text: "Paste it below." }],
      wanted: [plain("user", "Gmail address"), secret("password", "App password"), calendarLink("Not needed for mail. In Google Calendar, open the settings of a calendar and copy its secret address in iCal format. It can only be read.")],
    }, { sees: "Google sees which mails the assistant looks for and what it writes there.", manageUrl: "https://myaccount.google.com/apppasswords" }),
  account("fastmail-account", "Fastmail with an app password", "mail", "Mail, calendars and contacts at Fastmail", ["mail", "calendars", "contacts"], [...mailChanges, "events"],
    { imap: "imap.fastmail.com:993", smtp: "smtp.fastmail.com:465", smtpSecurity: "tls", calendar: "https://caldav.fastmail.com/", contacts: "https://carddav.fastmail.com/", hosts: [] },
    { steps: [{ text: "In Fastmail, open Settings, Privacy & Security, and make an app password for mail, contacts and calendars. The Basic plan has none." }], wanted: appPassword }),
  account("gmx", "GMX", "mail", "Mail at GMX", ["mail"], mailChanges,
    { imap: "imap.gmx.net:993", smtp: "mail.gmx.net:465", smtpSecurity: "tls", hosts: [] },
    { steps: [{ text: "In the settings of your GMX mailbox, allow access by IMAP." }, { text: "Switch on two-factor authentication there, and make an app password." }], wanted: appPassword }),
  account("web-de", "WEB.DE", "mail", "Mail at WEB.DE", ["mail"], mailChanges,
    { imap: "imap.web.de:993", smtp: "smtp.web.de:587", smtpSecurity: "starttls", hosts: [] },
    { steps: [{ text: "In the settings of your WEB.DE mailbox, allow access by IMAP." }, { text: "Switch on two-factor authentication there, and make an app password." }], wanted: appPassword }),
  account("mailbox-org", "mailbox.org", "mail", "Mail, calendars and contacts at mailbox.org", ["mail", "calendars", "contacts"], [...mailChanges, "events"],
    { imap: "imap.mailbox.org:993", smtp: "smtp.mailbox.org:465", smtpSecurity: "tls", calendar: "https://dav.mailbox.org/", contacts: "https://dav.mailbox.org/carddav/", hosts: [] },
    { steps: [{ text: "In mailbox.org, open the settings, then Security, and make an application password that covers mail, calendars and contacts." }], wanted: appPassword }),
  account("outlook-calendar", "Outlook calendar", "mail", "One calendar at Outlook.com or Microsoft 365, to read", ["one calendar"], [],
    { hosts: [], linkHosts: ["outlook.live.com:443", "outlook.office365.com:443"] },
    {
      steps: [{ text: "Mail at Outlook.com and Microsoft 365 cannot be connected, because Microsoft takes no app passwords for it." }, { text: "In Outlook on the web, open Settings, Calendar, Shared calendars. Publish a calendar and copy its ICS link." }],
      wanted: [{ ...calendarLink("Whoever has this address can read the calendar."), title: "ICS link", required: true }],
    }, { sees: "Microsoft sees when the calendar is read." }),
  account(nextcloudId, "Nextcloud", "files", "Files, calendars and contacts on your own Nextcloud", ["files", "calendars", "contacts"], ["files", "events"], undefined,
    { steps: [{ text: "Enter the address of your Nextcloud, sign in there, and agree that NewHarness may use your account." }], wanted: [plain("waitId", "Sign-in at your Nextcloud")] },
    { address: "https://{host}/", asksAddress: true, hosts: ["{host}"], sees: "It stays between this server and your Nextcloud." }),
  account("other-account", "Another provider", "mail", "Mail, calendars, contacts or files at any provider, also on a server at home", ["mail", "calendars", "contacts", "files"], [...mailChanges, "events", "files"], undefined,
    {
      steps: [{ text: "Look up the servers in the help pages of your provider, and use an app password if there are any. On a Synology, make a user of its own for this." }, { text: "Fill in only what you want to connect." }],
      wanted: [
        optional("user", "User name", "Often your whole mail address."), { ...secret("password", "Password"), required: false }, optional("imap", "Incoming mail (IMAP)", "Like imap.example.com:993. The connection is always encrypted."), optional("smtp", "Outgoing mail (SMTP)", "Like smtp.example.com:465."),
        optional("smtp_security", "Encryption for sending", "tls or starttls. Without it, starttls is used at port 587 and tls elsewhere."), optional("from", "Your mail address", "Only when it is not the user name."),
        optional("calendar", "Calendars (CalDAV)", "Like https://nas.local:5001/caldav/ada."), optional("contacts", "Contacts (CardDAV)", "Like https://nas.local:5001/carddav/ada."), optional("files", "Files (WebDAV)", "Like https://nas.local:5006."),
        calendarLink("In place of the calendars above: a link that needs no password. It can only be read."),
      ],
    }, { sees: "Your provider sees what the assistant looks for and what it writes there." }),
  google("google-calendar", "Google Calendar", "mail", "calendarmcp.googleapis.com", "Calendars at Google", ["calendars", "events", "free time"], ["events"], ["calendar.calendarlist.readonly", "calendar.events.freebusy", "calendar.events.readonly"], ["calendar.calendarlist.readonly", "calendar.events.freebusy", "calendar.events.readonly", "calendar.events"]),
  google("google-contacts", "Google Contacts", "mail", "people.googleapis.com", "People you know at Google", ["contacts", "your profile", "the directory of your organisation"], [], ["directory.readonly", "userinfo.profile", "contacts.readonly"], []),
  google("google-drive", "Google Drive", "files", "drivemcp.googleapis.com", "Files at Google", ["files", "folders"], ["files the assistant made or opened"], ["drive.readonly"], ["drive.readonly", "drive.file"]),
  google("google-docs", "Google Docs", "files", "docsmcp.googleapis.com", "Documents at Google", ["documents"], ["documents"], ["documents.readonly", "drive.readonly"], ["documents", "drive.readonly", "drive.file"]),
  google("google-sheets", "Google Sheets", "files", "sheetsmcp.googleapis.com", "Spreadsheets at Google", ["spreadsheets"], ["spreadsheets"], ["spreadsheets.readonly", "drive.readonly"], ["spreadsheets", "drive.readonly", "drive.file"]),
  google("google-slides", "Google Slides", "files", "slidesmcp.googleapis.com", "Presentations at Google", ["presentations"], ["presentations"], ["presentations.readonly", "drive.readonly"], ["presentations", "drive.readonly", "drive.file"]),
  google("google-chat", "Google Chat", "work", "chatmcp.googleapis.com", "Messages at Google Workspace", ["messages", "spaces", "members"], ["messages", "reactions", "spaces"], ["chat.spaces.readonly", "chat.memberships.readonly", "chat.messages.readonly"], ["chat.spaces.readonly", "chat.memberships.readonly", "chat.messages.readonly", "chat.messages.create", "chat.users.readstate", "chat.users.spacesettings", "chat.memberships", "chat.messages.reactions.create", "chat.spaces.create"], [{ text: "To let the assistant write, a Chat app has to be configured in the same project as well." }]),
  google("google-tasks", "Google Tasks", "notes", "tasksmcp.googleapis.com", "Tasks at Google", ["tasks", "task lists"], ["tasks", "task lists"], ["tasks.readonly"], ["tasks"]),
  {
    ...untried, id: "fastmail", name: "Fastmail", category: "mail", summary: "Mail, contacts and calendars at Fastmail", address: "https://api.fastmail.com/mcp", hosts: ["api.fastmail.com"], key: "bearer",
    ways: [register({ text: "Fastmail asks on its own page whether the assistant may only read, also change, or also send." }), withKey("API token", { text: "In Fastmail, open Settings, Privacy & Security, Manage API tokens, and make one. What it may do is chosen there." })],
    access: [{ id: "change", title: "What you choose at Fastmail", headers: {}, scopes: [] }], reads: ["mail", "contacts", "calendars"], changes: ["mail", "contacts", "calendars"], sees: sees("Fastmail"),
  },
  {
    ...untried, id: "dropbox", name: "Dropbox", category: "files", summary: "Files at Dropbox", address: "https://mcp.dropbox.com/mcp", hosts: ["mcp.dropbox.com", "www.dropbox.com", "api.dropboxapi.com"], clientSecret: true, authorizeExtras: { token_access_type: "offline" },
    ways: [ownApp(
      { text: "Open the App Console and choose Create app, with Scoped access and Full Dropbox.", url: "https://www.dropbox.com/developers/apps" },
      { text: "Under Permissions, tick these.", copy: [...dropboxReads, ...dropboxChanges].join(" ") },
      { text: "Under Settings, add this redirect URI.", copy: "{return}" },
      { text: "Copy the app key as the client ID, and the app secret as the client secret." },
    )],
    access: [read(dropboxReads), change([...dropboxReads, ...dropboxChanges])], reads: ["files", "folders", "shared links", "file requests"], changes: ["files", "folders", "shared links", "file requests"], sees: sees("Dropbox"),
  },
  {
    ...untried, id: "notion", name: "Notion", category: "notes", summary: "Pages and databases", address: "https://mcp.notion.com/mcp", hosts: ["mcp.notion.com"],
    ways: [register()], access: [change()], reads: ["pages", "databases", "comments"], changes: ["pages", "databases", "comments"], sees: sees("Notion"),
  },
  {
    ...untried, id: "todoist", name: "Todoist", category: "notes", summary: "Tasks and projects", address: "https://ai.todoist.net/mcp", hosts: ["ai.todoist.net", "todoist.com"],
    ways: [register()], access: [change(["data:read_write"])], reads: ["tasks", "projects", "comments"], changes: ["tasks", "projects", "comments"], sees: sees("Todoist"), manageUrl: "https://app.todoist.com/app/settings/integrations",
  },
  {
    ...untried, id: "ticktick", name: "TickTick", category: "notes", summary: "Tasks and lists", address: "https://mcp.ticktick.com", hosts: ["mcp.ticktick.com", "ticktick.com", "api.ticktick.com"],
    ways: [register()], access: [read(["tasks:read"]), change(["tasks:read", "tasks:write"])], reads: ["tasks", "lists"], changes: ["tasks", "lists"], sees: sees("TickTick"),
  },
  {
    ...untried, id: "slack", name: "Slack", category: "work", summary: "Messages and channels", address: "https://mcp.slack.com/mcp", hosts: ["mcp.slack.com", "slack.com"], clientSecret: true,
    ways: [ownApp(
      { text: "Make an app of your own in your workspace. Some workspaces let only an administrator do that.", url: "https://api.slack.com/apps" },
      { text: "Under Agents, switch on Slack Model Context Protocol (MCP) Server." },
      { text: "Under OAuth & Permissions, add this redirect URL.", copy: "{return}" },
      { text: "There, add these User Token Scopes to read.", copy: slackReads.join(" ") },
      { text: "To let the assistant write as well, add these too.", copy: slackChanges.join(" ") },
      { text: "Under Basic Information, copy the client ID and the client secret." },
    )],
    access: [read(slackReads), change([...slackReads, ...slackChanges])], reads: ["messages", "channels", "files", "canvases", "people"], changes: ["messages", "channels", "canvases", "reactions"], sees: sees("Slack"),
  },
  {
    ...untried, id: "linear", name: "Linear", category: "work", summary: "Issues and projects", address: "https://mcp.linear.app/mcp", hosts: ["mcp.linear.app"], key: "bearer",
    ways: [register(), withKey("API key", { text: "In Linear, open Settings, Account, Security & Access, and make a personal API key. It can be limited to reading there." })],
    access: [read(["read"], { address: "https://mcp.linear.app/mcp/readonly" }), change(["read", "write"])], reads: ["issues", "projects", "comments"], changes: ["issues", "projects", "comments"], sees: sees("Linear"),
  },
  {
    ...untried, id: "atlassian", name: "Atlassian", category: "work", summary: "Jira, Confluence and Trello", address: "https://mcp.atlassian.com/v2/mcp", hosts: ["mcp.atlassian.com", "auth.atlassian.com"], key: "basic",
    ways: [
      register({ text: "The administrator of an organisation decides which apps may sign in. If Atlassian refuses, ask them." }),
      {
        way: "key", steps: [{ text: "Works only where the administrator of your organisation allows API tokens here." }, { text: "Make an API token.", url: "https://id.atlassian.com/manage-profile/security/api-tokens" }],
        wanted: [plain("email", "Email address", "The one you sign in to Atlassian with."), secret("key", "API token")],
      },
    ],
    access: [read(atlassianReads), change([...atlassianReads, ...atlassianChanges])], reads: ["issues", "pages", "boards"], changes: ["issues", "pages", "cards"], sees: sees("Atlassian"),
  },
  {
    ...untried, id: "asana", name: "Asana", category: "work", summary: "Tasks and projects", address: "https://mcp.asana.com/v2/mcp", hosts: ["mcp.asana.com", "app.asana.com"], clientSecret: true,
    // Asana refuses a sign-in of such an app that names permissions, although it lists one.
    authorizeExtras: { scope: "" },
    ways: [ownApp(
      { text: "Open the developer console and choose Create new app, with the type MCP app.", url: "https://app.asana.com/0/my-apps" },
      { text: "Under OAuth, add this redirect URL, exactly as it stands here.", copy: "{return}" },
      { text: "Under Manage distribution, choose the workspaces that may use it." },
      { text: "Copy the client ID and the client secret." },
    )],
    access: [change()], reads: ["tasks", "projects"], changes: ["tasks", "projects"], sees: sees("Asana"),
  },
  {
    ...untried, id: "monday", name: "monday", category: "work", summary: "Boards and items", address: "https://mcp.monday.com/mcp", hosts: ["mcp.monday.com", "auth.monday.com"],
    ways: [register({ text: "The administrator of your monday account may have to approve the connection first." })], access: [change()], reads: ["boards", "items"], changes: ["boards", "items"], sees: sees("monday"),
  },
  {
    ...untried, id: "clickup", name: "ClickUp", category: "work", summary: "Tasks and documents", address: "https://mcp.clickup.com/mcp", hosts: ["mcp.clickup.com"],
    ways: [register()], access: [read(["read"]), change(["read", "write"])], reads: ["tasks", "lists", "documents"], changes: ["tasks", "lists", "documents"], sees: sees("ClickUp"),
  },
  {
    ...untried, id: "airtable", name: "Airtable", category: "work", summary: "Bases and records", address: "https://mcp.airtable.com/mcp", hosts: ["mcp.airtable.com", "airtable.com"],
    ways: [register({ text: "An administrator of your organisation may have to allow the connection first." })],
    access: [read(airtableReads), change([...airtableReads, "data.records:write", "schema.bases:write", "data.recordComments:write"])], reads: ["bases", "records", "comments"], changes: ["bases", "records", "comments"], sees: sees("Airtable"),
  },
  {
    ...untried, id: "miro", name: "Miro", category: "work", summary: "Boards and diagrams", address: "https://mcp.miro.com/", hosts: ["mcp.miro.com"],
    ways: [register()], access: [read(["boards:read"]), change(["boards:read", "boards:write"])], reads: ["boards"], changes: ["boards"], sees: sees("Miro"),
  },
  {
    ...untried, id: "stripe", name: "Stripe", category: "work", summary: "Payments and customers", address: "https://mcp.stripe.com", hosts: ["mcp.stripe.com", "access.stripe.com"],
    ways: [register({ text: "This reaches real money. Leave the tools that change something at Ask." })], access: [change(["mcp"])], reads: ["customers", "payments", "products"], changes: ["customers", "payments", "products"], sees: sees("Stripe"), manageUrl: "https://dashboard.stripe.com/settings/user",
  },
  {
    ...untried, id: "github", name: "GitHub", category: "code", summary: "Repositories, issues and pull requests", address: "https://api.githubcopilot.com/mcp/", hosts: ["api.githubcopilot.com"], key: "bearer",
    ways: [withKey("Personal access token", { text: "Make a fine-grained token. Choose the repositories, and give it only the permissions the assistant needs.", url: "https://github.com/settings/personal-access-tokens/new" })],
    access: [read([], { headers: { "X-MCP-Readonly": "true" } }), change()], reads: ["repositories", "issues", "pull requests"], changes: ["repositories", "issues", "pull requests"], sees: sees("GitHub"), manageUrl: "https://github.com/settings/personal-access-tokens",
  },
  {
    ...untried, id: "gitlab", name: "GitLab", category: "code", summary: "Projects, issues and merge requests, also on a server of your own", address: "https://{host}/api/v4/mcp", asksAddress: true, hosts: ["{host}"], key: "bearer",
    ways: [
      register({ text: "The address is gitlab.com, or that of your own GitLab. Its administrator or the owner of your group has to allow MCP there." }),
      withKey("Personal access token", { text: "The address is gitlab.com, or that of your own GitLab." }, { text: "In GitLab, make a fine-grained personal access token with the resource MCP tool and the permission Execute, and with those for what the assistant should see. Older kinds of tokens are refused." }),
    ],
    access: [read(["mcp"], { headers: { "X-Gitlab-Mcp-Server-Read-Only": "true" } }), change(["mcp"])], reads: ["projects", "issues", "merge requests"], changes: ["issues", "merge requests"], sees: sees("GitLab"),
  },
  {
    ...untried, id: "sentry", name: "Sentry", category: "code", summary: "Errors and performance of your programs", address: "https://mcp.sentry.dev/mcp", hosts: ["mcp.sentry.dev"],
    ways: [register()], access: [read(["org:read", "dashboard:read", "saved_query:read"]), change()], reads: ["errors", "projects", "dashboards"], changes: ["issues", "projects", "alerts"], sees: sees("Sentry"),
  },
  {
    ...untried, id: "home-assistant", name: "Home Assistant", category: "home", summary: "Lights, heating and sensors at home", address: "http://{host}:8123/api/mcp", asksAddress: true, hosts: ["{host}"], key: "bearer", clientId: "{origin}",
    ways: [
      withKey("Long-lived access token", { text: "In Home Assistant, add the integration Model Context Protocol." }, { text: "To let the assistant only look, switch on Read-only there, under Settings, System, AI." }, { text: "Open your profile there, then Security, and make a long-lived access token. The usual address needs one of an administrator." }),
      { way: "own-address", steps: [{ text: "Only when your Home Assistant has an address that starts with https://. Sign in there as an administrator." }, { text: "In Home Assistant, add the integration Model Context Protocol." }], wanted: [] },
    ],
    access: [{ id: "change", title: "What you choose in Home Assistant", headers: {}, scopes: [] }], reads: ["the state of your home"], changes: ["lights, switches and other devices"], sees: "It stays between this server and your Home Assistant.",
  },
  {
    ...untried, id: "hugging-face", name: "Hugging Face", category: "reference", summary: "Models, datasets and papers", address: "https://huggingface.co/mcp?login", hosts: ["huggingface.co"],
    ways: [register()], access: [read(["openid", "profile", "read-mcp", "read-repos"]), change()], reads: ["models", "datasets", "papers", "your repositories"], changes: ["your repositories"], sees: sees("Hugging Face"),
  },
  {
    ...untried, id: "context7", name: "Context7", category: "reference", summary: "Documentation of programming libraries", address: "https://mcp.context7.com/mcp/oauth", hosts: ["mcp.context7.com", "clerk.context7.com"],
    ways: [register()], access: [read(["profile", "email"])], reads: ["documentation of libraries"], changes: [], sees: "Context7 sees what the assistant looks up.",
  },
  {
    ...untried, id: "microsoft-learn", name: "Microsoft Learn", category: "reference", summary: "Documentation of Microsoft", address: "https://learn.microsoft.com/api/mcp", hosts: ["learn.microsoft.com"],
    ways: [{ way: "none", steps: [], wanted: [] }], access: [read()], reads: ["documentation"], changes: [], sees: "Microsoft sees what the assistant looks up.",
  },
  {
    ...untried, id: "deepwiki", name: "DeepWiki", category: "reference", summary: "Explanations of public repositories", address: "https://mcp.deepwiki.com/mcp", hosts: ["mcp.deepwiki.com"],
    ways: [{ way: "none", steps: [], wanted: [] }], access: [read()], reads: ["explanations of public repositories"], changes: [], sees: "DeepWiki sees what the assistant looks up.",
  },
];
