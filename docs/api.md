# The HTTP API

Most of what the interface can do, a program of yours can do too, with an API key. What needs a person in a browser is [listed below](#what-a-key-can-never-do). It uses the same requests, the same checks and the same refusals as the interface.

- [Make a key](#make-a-key)
- [Make a request](#make-a-request)
- [Try it in Settings](#try-it-in-settings)
- [When the password is needed](#when-the-password-is-needed)
- [Answers and refusals](#answers-and-refusals)
- [Files](#files)
- [Send a message and read the reply](#send-a-message-and-read-the-reply)
- [What a key can never do](#what-a-key-can-never-do)

## Make a key

In **Settings**, **API**, choose **Make a key**. It needs your password.

- **Reading only** can look at everything you can see and changes nothing. **Reading and changing** can do what you can do, including deleting things, starting work and answering permission requests. Some requests only a person can agree to, in a browser: a change to this app that the assistant proposes, handing a file to an MCP server, sending a mail, deleting an event, and moving the commands of a workspace to another computer or back. A key can still decline to hand over a file.
- An end date is optional.
- One person can have up to 50 keys.
- The key is shown once. The server keeps only a hash of it, so a lost key is replaced, not found.

A key acts as you and has your role. It can see nothing that you cannot. Whoever has it can do the same, so keep it like a password: not in a command's arguments on a shared machine, and not in a repository.

A key stops working at once when you remove it, when its end date passes, when you change your password, and when an administrator ends all your sessions, removes your second factor, disables your account or deletes it. A request that ends its own key this way, such as deleting your account, still gets its answer.

If the server is open to your home network without a certificate, keys cross that network unencrypted, as passwords do. See [Reaching the server](administration.md#reaching-the-server).

## Make a request

`POST /api/v1/<method>`, with the key in a header and the method's values under `params`:

```bash
export NEWHARNESS_KEY='nh_...'

curl http://localhost:8080/api/v1/projects.list \
  -H "Authorization: Bearer $NEWHARNESS_KEY" \
  -d '{}'

curl http://localhost:8080/api/v1/projects.create \
  -H "Authorization: Bearer $NEWHARNESS_KEY" \
  -d '{"params": {"name": "Garden"}}'
```

Every method a key can use, with its values and its answer, is in the OpenAPI description at `/api/v1/openapi.json`. That address needs no key, because it says nothing about your server but its version. Many tools can read it.

A session cookie is not accepted here, and pages of other sites cannot use the API.

## Try it in Settings

**Settings**, **API** ends with the **API reference**: every method a key can use, by area, with its values and its answer. A filter finds a method by name.

To try one, paste a key into **Key to try with**, open the method, change the request and choose **Send**. The request is the real one, made with the key and without your sign-in, so the status and the answer are what your program will get. It acts on your own data: a method that changes things asks first, each time.

- The key is kept only while that page is open. It is not saved in the browser, and **Forget the key** drops it at once.
- **Copy as curl** gives the same request for a terminal, with `$NEWHARNESS_KEY` in place of the key.
- The addresses under [Files](#files) are described there and not sent from there.

## When the password is needed

Some requests ask for the password again in the interface, for example deleting an account or saving a model connection. They need it here too, in `confirm` beside `params`. If you have a second factor, add its current code.

```bash
curl http://localhost:8080/api/v1/server.updateSettings \
  -H "Authorization: Bearer $NEWHARNESS_KEY" \
  -d '{"params": {"offline": true}, "confirm": {"password": "...", "secondFactor": "123456"}}'
```

Avoid storing your password in a script. Most requests do not need it.

## Answers and refusals

What a method answers is under `result`. A refusal has a code and a sentence that says what to do:

```json
{"error": {"code": "not-found", "message": "That project no longer exists."}}
```

| Status | Meaning |
|---|---|
| 200 | Done |
| 400 `invalid` | A value is missing or wrong. The message names it |
| 401 | No key, a wrong one, or one that has ended. If it ended while the request was running, the message says so, and what was asked for may have been done |
| 403 `refused` | This key or this person may not do that |
| 403 `password-required`, `second-factor-required`, `wrong-password` | See above |
| 404 `not-found` | No such method, or no such thing of yours |
| 405 | Not a `POST` |
| 409 `conflict` | It clashes with what is there or what is going on |
| 413 | The body is larger than 4 MB |
| 429 | Too many wrong keys, or 20 requests of this key are still waiting. `Retry-After` says how many seconds to wait |
| 500 `internal` | Something went wrong in the server. Its log has the details |
| 503 | Something it needs is missing, such as a model or the database |

Wrong keys are slowed down as wrong passwords are. See [Wrong passwords and the proxy](administration.md#wrong-passwords-and-the-proxy).

## Files

Files go in as the plain body of a `POST` to an address of their own, with the same header. This needs a key that may change things.

| Address | What it takes |
|---|---|
| `/api/upload?conversation=<id>&name=<file name>` | A file for a message. With `private=1` it is marked as private. Name the `id` it answers with in `attachments` of `conversations.send` |
| `/api/picture-view?conversation=<id>&attachment=<id>` | A smaller copy of a picture for the model: PNG or JPEG, up to 3 MB and 1,568 points on its longest side. With `file` in place of `attachment` it is for a file the conversation made |
| `/api/project-file?project=<id>&name=<file name>` | A reference file for a project |
| `/api/skill?name=<file name>` | A skill. It is scanned, and `skills.install` installs it |
| `/api/connector-bundle?name=<file name>` | A `.mcpb` bundle. It is read, and `connectors.save` saves it |
| `/api/plugin?name=<file name>` | A plugin: `.zip`, `.tar` or `.tar.gz`, up to 50 MB. It answers with what the plugin would bring, and `plugins.install` installs it |
| `/api/memory-import?name=<file name>` | A list of memories: `.txt`, `.md`, `.json` or `.zip`, up to 5 MB. It answers with up to 500 lines, and nothing is kept before `memory.import`. For the next lines add `skip=<number>` |
| `/api/workspace?name=<file name>` | A `.zip`, `.tar` or `.tar.gz` that becomes a workspace. The answer comes when everything is unpacked, and `leftOut` in it counts links that lead out, devices and the like, which no workspace gets |
| `/api/workspace-file?workspace=<id>&path=<path>` | One file for a workspace, up to 200 MB. It answers with `act`, the change that `workspaces.undoFile` takes back. Over a file that is there it needs `replace=1`, and while a helper works on that file `evenIfHelper=1`; without them the answer is 409, and `reason` in it says which one is missing. A key cannot change files that make programs run, such as `.envrc` |

```bash
curl "http://localhost:8080/api/project-file?project=$PROJECT&name=plan.md" \
  -H "Authorization: Bearer $NEWHARNESS_KEY" --data-binary @plan.md
```

When the answer to an upload holds `wantsView`, the picture is large or of a kind that not every model program takes. The number is the longest side the model should be shown. Make a smaller copy and send it to `/api/picture-view` before you send the message; afterwards it is refused with 409. Without a copy the model is shown the original, if it can be.

Methods that produce a file answer with a `ticket`. It works once, for a minute, with a key of the same person:

```bash
curl http://localhost:8080/api/download/$TICKET \
  -H "Authorization: Bearer $NEWHARNESS_KEY" -o conversation.md
```

`GET /api/picture` gives a picture as often as you ask, with any key of its owner. Name it with `conversation` and `attachment`, with `conversation` and `file` (an `id` from `files.list`), or with `workspace` and `path`:

```bash
curl "http://localhost:8080/api/picture?workspace=$WORKSPACE&path=chart.png" \
  -H "Authorization: Bearer $NEWHARNESS_KEY" -o chart.png
```

It gives PNG, JPEG, GIF, WebP, AVIF, BMP and SVG, told by the first bytes and not by the name. Anything else is refused with 415, and a picture over 25 MB or 50 million points with 413. Other files come as a download. With `view=1` you get the smaller copy that the model is shown, where there is one.

For these addresses a refusal is `{"problem": "..."}`.

## Send a message and read the reply

Sending answers as soon as the message is in, not when the reply is done. Ask for the conversation until its `activity` is `idle`; `afterSeq` leaves out the events you already have.

```bash
curl http://localhost:8080/api/v1/conversations.create \
  -H "Authorization: Bearer $NEWHARNESS_KEY" -d '{"params": {"kind": "chat"}}'
curl http://localhost:8080/api/v1/conversations.send \
  -H "Authorization: Bearer $NEWHARNESS_KEY" -d '{"params": {"id": "<id>", "text": "Hello"}}'
curl http://localhost:8080/api/v1/conversations.open \
  -H "Authorization: Bearer $NEWHARNESS_KEY" -d '{"params": {"id": "<id>"}}'
```

With `"spoken": true` beside the text, the answer is asked for in one to three short sentences and without reasoning, for a program that reads it aloud. This works only in a chat, and counts for that one message.

While a conversation waits for a decision, the question stands in `pending`. Answer it with `conversations.answer` and its `id` as `requestId`. One of the kind `device` waits for a computer: `{"kind": "device", "here": false}` goes on without it. If it has `asking`, a computer asks its person about a folder of its own. It then goes away once it is answered there, and a key cannot answer it.

There are no live events over HTTP. An incognito conversation made this way stays in memory until you delete it with `conversations.delete` or the server restarts.

## What a key can never do

Some things need a person in a browser, so that a stolen key cannot be turned into a new way in to your account or a lasting way out of it. A key cannot:

- make, list or remove API keys, or change your password or second factor. An administrator's key cannot make password reset codes or remove someone's second factor.
- add, change or remove a device for notifications, or say which hosts they may go to.
- change the address at which the server is reached.
- add, change or remove a [computer](guide/computers.md), choose where the commands of a workspace or an MCP server run, or answer what a computer asks about a folder on it.
- list or change which [folders of the server's machine](guide/folders.md) are offered to people.
- save, test or remove a [git host](guide/pulls.md), open, push to, answer, watch or merge a pull request, have the agent repair one, or post a review.
- share a copy, or offer a helper or a skill to others.
- use [terminals](guide/terminals.md) or [previews](guide/previews.md).
- set a goal for a conversation.
- make, change, try, switch or delete a line for work orders, or decide on an order: edit or approve its brief, release a file, let it go on, turn it down or delete it. It can read lines and orders, and make an order.
- fetch skills from an address, or keep sources of skills. It can upload a skill.
- make the secret with which other programs start work.
- write to files that make programs run, such as `.envrc`.
- turn speech into text or text into speech.
- finish the sign-in to an MCP server with a pasted address. It can start one.
