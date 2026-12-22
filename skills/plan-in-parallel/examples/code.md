# Example: a notes page

`api` and `page` start at once because the shape is agreed. `test-api` waits for `api` only.

| Task | Helper | Needs | Files |
|---|---|---|---|
| api | builder | nothing | api.js |
| page | builder | nothing | page.js |
| test-api | checker | api | none |
| join | joiner | api, page | index.js |

```json
{"tasks": [
  {"id": "api", "helper": "builder", "task": "In /workspace/api.js, export listNotes(): it reads /workspace/notes.json and returns [{id, title}] in file order. Report what you exported.", "files": ["api.js"], "check": "listNotes() returns the saved notes"},
  {"id": "page", "helper": "builder", "task": "In /workspace/page.js, export showNotes(notes): it turns [{id, title}] into an HTML list and escapes titles. Report what you exported.", "files": ["page.js"], "check": "a title with < is shown as text"},
  {"id": "test-api", "helper": "checker", "task": "Call listNotes() from /workspace/api.js with node. It must return [{id, title}] in the order of notes.json. Test nothing else; others are still writing. Report the output.", "needs": ["api"], "check": "the output was compared with notes.json"},
  {"id": "join", "helper": "joiner", "task": "In /workspace/index.js, print showNotes(listNotes()), using page.js and api.js beside it. Report what it prints.", "needs": ["api", "page"], "files": ["index.js"], "check": "node index.js prints the list"}
]}
```
