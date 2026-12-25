# The built-in shell

Interprets commands where the kernel cannot confine programs, so that no program has to be started for the model. It also holds the built-in git. It runs in Deno, as one process for each command, without any permission.

**Entry points**

- `src/main.ts` is the program. The core starts it with a role: shell, Python, git, or a check of itself.
- `src/shell.ts` interprets the shell language with just-bash, `src/python.ts` runs Python with Pyodide, `src/git.ts` is git.
- `src/wire.ts` is its only way out: messages on its input and output.
- `wheels.json` names the Python packages for the image, each with its hash. Deno and Pyodide stand in `apps/server/Dockerfile`.

`pnpm build` bundles it. Nobody imports this package.

**What it may not do**

- Open a file, connect, or start a program. It asks the core for each file, and the core checks the path.
- Import anything but its messages in `protocol`, the libraries that interpret, and its own files.

More: [Security model](../../docs/development/security-model.md#the-built-in-shell), [record 0031](../../docs/decisions/0031-built-in-shell.md), and for users [Commands](../../docs/guide/commands.md).
