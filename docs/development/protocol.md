# Protocol

Everything the interface and the server say to each other is defined once, in `packages/protocol`, as [Zod](https://zod.dev) schemas. The same definitions check a message when it arrives, give TypeScript its types, and describe the HTTP API.

For how to use the API from a program, see [The HTTP API](../api.md). This page is about changing the protocol.

## The three kinds of definitions

**Entities** are the things that are sent: a conversation, a project, a session. They are in `src/entities.ts`, or in the file of their area.

**Methods** are the requests. A method has a name such as `workspaces.copy`, a schema for its values and a schema for its result:

```ts
"workspaces.copy": method(z.object({ id, conversationId: id.optional() }), Workspace),
```

`src/method.ts` has the few helpers: `method`, `id`, `none` for a method without values and `done` for one without a result.

**Events** are what the server sends by itself. Each is an object with a `type`, and all of them together form `PushedEvent`.

## Where they are

| File | What is in it |
|---|---|
| `src/entities.ts` | Shared entities, `PROTOCOL_VERSION`, the limits of attached files |
| `src/methods.ts` | The core's own methods and events, the messages of the connection, and the merged lists |
| `src/areas/<area>.ts` | Everything of one area: entities, methods, access, events |
| `src/api.ts` | What an API key needs for each method, and the body of an API request |
| `src/index.ts` | What the package exports. The name of an exported schema is also its name in the API description |
| `src/holder.ts`, `src/holder-channel.ts` | The messages between a server and a runner. A separate protocol, which the interface never gets |
| `src/engine.ts` | The messages between the core and the built-in shell |

## The two ways to call a method

**The interface** opens a WebSocket at `/api/protocol`. A request is `{id, method, params, confirm?}`. The answer has the same `id` and either a `result` or an `error` with a code and a sentence. Events arrive as `{event}` on the same connection.

**A program** sends `POST /api/v1/<method>` with an API key. The body is `{"params": …}` and, where needed, `"confirm"`.

Both run through the same `dispatch`. A new method therefore appears in the HTTP API and in its description without more work.

Signing in, setting up, taking an invitation and resetting a password happen before there is a session. They are plain HTTP under `/api` and are defined as `signInRequests`.

## What is checked, and in which order

`packages/core/src/server/dispatch.ts` does this for every call:

1. The session or the key is still valid, and the person is not disabled.
2. The method exists.
3. If the administrator requires a second factor and the person has none yet, only the methods for setting it up work.
4. An API key may use this method at all (see below).
5. The method is not for administrators only, or the person is one.
6. The values fit the schema. The answer names the first three problems.
7. If the method is sensitive, the password is right, and the second factor if there is one.
8. The handler runs.

A handler never reads who is asking from the values. It gets a `Caller`, made from the session or the key, and reaches data through the caller's own space. An id of another person's item is therefore simply not found.

An error that is meant for people is a `UserError` with a code and a sentence. Any other error is written to the log, and the caller gets a general sentence.

### What an API key may do

Each method has one of three levels in the `…Access` record of its area:

| Level | Meaning |
|---|---|
| `read` | Any key |
| `change` | A key that may change things |
| `browser` | No key. Only a person in a browser |

TypeScript insists on an entry for every method, so none can be forgotten. Take `browser` for whatever would let a key widen its own rights or speak for the person, such as passwords, keys and answers to permission cards. [What a key can never do](../api.md#what-a-key-can-never-do) is the promise to users.

`administrator` and `sensitive` are not in the protocol package. They stand beside the handler in the core.

## Adding a method, step by step

The example is `workspaces.compare`, which says how a copy of a workspace differs from its original. It is in the area `copies`.

1. **Define it** in `packages/protocol/src/areas/copies.ts`, in `copiesMethods`. Give every text a longest length and every list a longest size. Say in a comment what a name does not say.
2. **Give it an access level** in the same file:

   ```ts
   export const copiesAccess = {
     "workspaces.copy": "change", "workspaces.compare": "read", …
   } as const satisfies AccessOf<typeof copiesMethods>;
   ```

3. **Write the handler** in the core, in the feature of the area. Here it is `packages/core/src/workspace/copies-feature.ts`:

   ```ts
   "workspaces.compare": { run: ({ id }, { space }) => back.compare(space, id) },
   ```

   The types of the values and of the result come from the definition. Add `administrator: true` if only administrators may call it, and `sensitive: true` if it needs the password again. `sensitive` can also be a function that decides from the values.
4. **Call it from the interface** with `call("workspaces.compare", { id })` from `apps/web/src/state/calls.ts`. It asks for the password by itself when the server wants it. `explain(error)` turns an error into a sentence.
5. **Add it to the isolation test,** in `tests/unit/server/isolation-areas/copies.ts`. That test compares its list with all methods and fails when one is missing. Put the method under `attacks`, with the ids of the first person: the second person then calls it and must be refused. Put it under `ownOnly` if its values name nothing that could belong to somebody else.
6. **Run `pnpm test:fast`.**

If the method takes the id of anything, step 5 is the important one. It is how the project knows that people cannot reach each other's data.

## Adding an event

1. Add it to the `…Events` array of the area: `z.object({ type: z.literal("things.changed") })`.
2. Send it from the core through the bus, to one person or to those who have a conversation open.
3. Handle it in `apps/web/src/state/`.

An event says that something changed, and carries the new state only when it is small. A page that was away asks again for what it shows, so nothing may depend on an event having arrived.

## Adding an area

1. Make `packages/protocol/src/areas/<area>.ts` with `<area>Methods`, `<area>Access` and `<area>Events`. Without events it is `[] as const`.
2. Add the area to `methods` and `PushedEvent` in `methods.ts`, to `declared` in `api.ts`, and to the exports in `index.ts`.
3. Make a feature module in the core and list it in `packages/core/src/features.ts`.
4. Make a file in `tests/unit/server/isolation-areas/` and list it in the `index.ts` there.

## Versions

`PROTOCOL_VERSION` is 1. The server names it when a page asks for its session and when the WebSocket opens. A page with another number stops and tells the person that it is outdated.

The interface is served by the server it talks to, so the two normally match. The exception is a page that stayed open during an upgrade. That is why:

- **Adding** a method, an event, or an optional value does not change the number.
- **Removing or renaming** something, or giving it another meaning, breaks open pages and programs that use the API. Please ask in an issue first.

The protocol of runners has a version of its own, `holderVersion` in `holder.ts`, with a major and a minor number, because a runner is a second machine that may be upgraded later.
