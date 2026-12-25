# 0010: An HTTP API with keys

The owner wants everything the interface does to be there for programs too. The interface already does all of it through one list of methods over a WebSocket, so the API is that list over HTTP: `POST /api/v1/<method>`. There is no second list and no second set of checks. `packages/core/src/server/dispatch.ts` runs every method for every caller, and `caller.by` says how they ask, so that a rule can depend on it.

**A key instead of the cookie.** Under `/api/v1/` only `Authorization: Bearer nh_...` counts and the cookie is never read. Another site cannot send that header without permission, which nobody gets: there are no cross-origin headers, and a foreign `Origin` is refused. The five upload addresses and the download address take a key as well. No other address does, not even the WebSocket.

**What a key may do is said per method,** in `methodAccess` in `packages/protocol/src/api.ts`: `read`, `change` or `browser`. A method without an entry does not compile. `read` means nothing the person has is different afterwards and nothing is started. So listing MCP servers with a reading key does not start them, as the interface's request does, and asking one for its resources counts as changing. The one exception is a derived one: searching memories may fill in the search index of texts that have none yet, with the search model. `browser` covers keys, passwords and second factors, including those an administrator resets for others, so that a stolen key cannot be made into a lasting way in. It covers saving, testing and removing a git host too (record 0042). Terminals, previews, and whatever is said or merged at a git host in the person's name belong there as well once they are built. A push from a workspace is refused to a key too, by the method itself, because fetching and pulling through the same method stay open to a key that may change things: what reaches a git host under the person's name is what a person clicked in a browser.

**Keys.** 256 random bits, kept as a hash and compared in constant time. A key begins with a part that names it, which is shown in the list and in the audit log. Everything that signs a person out everywhere ends their keys too: changing the password, a reset code, ending all sessions, removing the second factor as an administrator, and disabling the account. Whoever had to be kept out could have made one.

**Guessing.** Wrong keys wait as wrong passwords do, and the right one ends the count: by the key they name, and by address where the server can tell addresses apart. Without a trusted proxy every caller can look the same, and one counter for all would let anyone shut out everybody's programs. Guesses at keys that do not exist are then not slowed, only hopeless. A removed key stays in the table without its name, so that a program still using it is told so and does not make others at its address wait.

**Held connections.** Some requests wait for a model. A key may have 20 waiting. If it ends meanwhile, it gets a refusal instead of the result, even though the work may have been done, and the refusal says so. A request that ends its own key, such as deleting the account, is answered as done.

**Not included.** Live events over HTTP. A program asks again with `afterSeq`.

**Checked by** `tests/unit/server/api.test.ts`, `tests/unit/server/isolation.test.ts` and `tests/e2e/api.spec.ts`.
