# The command sandbox

Starts a program so that it sees only the folders it was given and has no network. On Linux it uses bubblewrap and a system call filter. `src/seatbelt.ts` is for macOS and is not used by the server.

**Entry points**

- `src/bubblewrap.ts` turns a `SandboxPolicy` into the arguments of bubblewrap.
- `src/run.ts` starts and ends processes: `spawnSandboxed`, `runSandboxed`, `endSandboxed`, and `checkSandbox`, which really tries it.
- `src/open-inside.ts` opens a file below a folder without following a link out of it.
- `programs/` holds what is copied into the image for use inside the sandbox. **Everything in that folder lands in the image,** so put nothing else there.

**What it may not do**

- Decide what a person may do. It gets a policy and carries it out.
- Start a program with fewer walls when something is missing. It fails.
- End a process with a plain `kill`. Use `endSandboxed`.

A change here needs the maintainer's word first. Its tests are in `tests/security/` and run in a Linux container.

More: [Security model](../../docs/development/security-model.md#the-command-sandbox), [record 0002](../../docs/decisions/0002-command-sandbox.md).
