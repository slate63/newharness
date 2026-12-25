# Extending

Recipes for changes that come up often. Before a larger change, open an issue, as [CONTRIBUTING.md](../../CONTRIBUTING.md) says.

## Ask first

These need the maintainer's word before you write the code:

- any larger change;
- a new test file;
- a new dependency that uses the network or has a copyleft licence;
- a new tool for the model: the list is short on purpose, because every tool takes room in a small window. A feature can extend `find` and `read` instead;
- a change to the sandbox, to the permission rules or to the list of destructive commands;
- a change to the protocol that breaks open pages or programs;
- a desktop app, which was [taken out for now](../decisions/0067-desktop-app-taken-out.md).

These are not accepted: telemetry, open registration, sign-in through another company, and commands of a model outside the sandbox or the built-in shell.

Every new dependency needs an entry in `THIRD_PARTY_NOTICES.md`. A decision that others should know gets a record in `docs/decisions/` with the next number.

## A model adapter

An adapter teaches the server to speak to one more kind of model program. If the program answers in the format of an existing kind, you do not need one: people choose that kind and give the address.

1. Add the name of the kind to `ConnectionKind`. It stands in two places, `packages/protocol/src/entities.ts` and `packages/runtime/src/types.ts`.
2. In `packages/runtime/src/`:
   - `http.ts`: the address of each request, the headers with the key, and how a failure is read;
   - `chat.ts`: how a request looks and how the stream is read. For a different format, write a file of its own, as `anthropic.ts` is;
   - `context.ts`: how to ask for the length of the window and whether the model sees pictures;
   - `backend.ts`: the list of models, and emptying the cache if the program can do that.
3. Put the usual port in `packages/core/src/built-in/change-tools.ts`.
4. In the interface, add the kind and its usual address to `apps/web/src/settings/connection-dialog.tsx`, and its name to `strings/en/models.ts`.
5. Run `pnpm conformance --kind <kind>` against a real program, and put the result in the pull request.
6. Add the kind to the guide, [Connect a model](../../README.md#connect-a-model), and to `NH_MODEL_KIND` in [Administration](../administration.md#settings-from-the-environment).

Rules for an adapter:

- It opens no connection. It uses the `fetch` of the endpoint it is given, which goes through the network helper.
- A stream ends with a `done` part, or with a `ModelError` that says what was wrong: `unreachable`, `overflow`, `refused` or `interrupted`. The loop acts on that word.
- When the window is too small, it must be `overflow`, or the conversation is not made shorter.
- If a program does not say how long its window is, say that it is not known. Do not guess. See [record 0009](../decisions/0009-context-length.md).

## A settings page

1. Add its name to `SettingsSection` and to `sections` in `apps/web/src/state/route.ts`. That gives it an address.
2. Add it to a group in `apps/web/src/settings/menu.ts`, with an icon. Name the feature it belongs to if the server may lack it.
3. Write the page in `apps/web/src/settings/` and add it to `screens` in `settings-screen.tsx`.
4. Put its texts in the strings (see below) and its name under `sections` in `strings/en/settings.ts`.
5. If it needs styles, make a file in `apps/web/src/styles/` and import it in the component that uses it, not in `main.tsx`.

A page for administrators belongs in the group for administration. Hiding it is only a convenience: the methods it calls must have `administrator: true` in the core.

## Texts of the interface, and guides

All words that people see are in `apps/web/src/strings/en/`, one file for each part, joined in `apps/web/src/strings.ts`. A component holds no text of its own.

1. Add the text to the file of its part, or make a new file and add it to `strings.ts`.
2. Write plain, short sentences in sentence case. Say what the person can do next.
3. Write "MCP server" for people, also where the code says `connector` ([record 0008](../decisions/0008-mcp-name.md)).

Guides for users are in `docs/guide/`, one page for each subject. When you rename a button, search the guides for the old name in the same change.

The headings of `docs/administration.md` have a second use. The assistant can look up that page with the tool `guide`, which finds sections by their `##` and `###` headings and gives at most 6,000 characters of one. Keep a section shorter than that, and its heading clear.

## A built-in skill

A skill is a folder with a `SKILL.md`. Those in `skills/` come with the app.

1. Make `skills/<name>/SKILL.md`. The name has lowercase letters, digits and dashes, and is the same as the folder's.
2. Begin the file with the name, a description of at most 1,024 characters and the licence:

   ```yaml
   ---
   name: word-documents
   description: What it does, and when to use it.
   license: Apache-2.0
   ---
   ```

3. Put programs in `scripts/`. The model finds the folder at `/skills/<name>`.
4. Write for a small model: short steps, one way to do each thing, and a check at the end.
5. Try the programs in the command sandbox **and** in the built-in shell, which has fewer programs. [What the built-in shell can do](../guide/commands.md#what-the-built-in-shell-can-do) lists them.

The description is in the window of every conversation, so each word costs room everywhere. The rest is read only when the skill is used. People cannot remove a built-in skill, but they can switch it off.

A change in `skills/` makes `pnpm test:fast` run all quick tests.

## A picked skill

The list of skills from other people's repositories is `skills/picked.json` ([record 0052](../decisions/0052-skills-from-repositories.md)). It holds only a pointer and our own words, never a text of the skill.

1. Read the whole skill, its programs too. Check its licence.
2. Add an entry with `name`, `text`, `category`, `address`, `repository`, `folder`, `commit`, `licence`, `tokens`, `checked` and `notes`.
   - `text` is a sentence of your own, at most 300 characters.
   - `commit` is the full id. People get exactly the version you read.
   - `checked` is the day you read it.
   - `notes` are at most five short remarks, such as what it needs.
3. Look at **Settings**, **Skills** on a development server. If the file has a fault, the list is empty and the server's log says so.

The form is `PickedSkill` in `packages/protocol/src/areas/skill-sources.ts`.

## A picked MCP server

The programs under **MCP**, **Discover** are in `packages/core/src/market/picked.ts` ([record 0065](../decisions/0065-finding-mcp-servers.md)). Each is a project of somebody else on GitHub.

1. Check that the npm or PyPI page of the package names the GitHub repository as its source, and that the licence allows use.
2. Read the source. Find every host it contacts, whether it reports its use to anyone, and whether it reaches the web through `HTTPS_PROXY`. A program that opens connections of its own does not work in the sandbox.
3. Add an entry with one exact version, `hosts`, the values it needs in `wanted`, and notes on what to know. Switch reports of its use off in `environment`. A value that is not named in `environment` is kept as a secret.
4. Set `read` to the day you read the source. Fill in `checked` only for one that you ran in the sandbox and used.

## A service in the list

The ready-made services are in `packages/core/src/connectors/services.ts` ([record 0029](../decisions/0029-services-and-sign-in.md)).

1. Add an entry with one of the helpers there. Which one depends on how the sign-in works: by itself, with an app that the administrator registers, or with a key.
2. Name every host it needs in `hosts`. A host that is missing is blocked.
3. Leave `checked` empty. The entry then says **Not tried yet**.
4. Run `node scripts/check-services.ts <id>`. It asks the service only what is public and sends no key.
5. Sign in with a real account, try the tools, and look at which of them only read. Then fill in `checked` with the date and `quietTools` with the names of the tools that only read.

Do not fill in `checked` for a service that you have not signed in to.

## A feature in the core

1. Write a `FeatureModule` in the folder of its subject and list it in `packages/core/src/features.ts`. [How the core is put together](architecture.md#how-the-core-is-put-together) says what it can contain.
2. Define its methods and events: [Protocol](protocol.md#adding-an-area).
3. If it stores something, add a migration: [Storage](storage.md#migrations).
4. If it reaches a host, name the host and the purpose in `hosts`, and add it to [Privacy](../privacy.md#what-can-leave-the-server).
5. If it brings in text that the person did not write, say so: [Security model](security-model.md#text-from-outside).
