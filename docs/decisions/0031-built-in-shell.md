# 0031: A built-in shell where the kernel cannot confine programs

Date: 2026-12-24

Many NAS systems have a kernel without user namespaces, so the command sandbox cannot start. The assistant then had no commands at all, no charts and no scripts of skills. Running the commands without a sandbox was never a choice.

- **Commands are interpreted, not run.** just-bash reads the shell language, Pyodide is Python in WebAssembly, and Deno runs both without any permission. No program of the system is started for the model.
- **One process for each command,** outside the server's own process. It asks the server for every file, and the server checks each path against the folders of that conversation. It answers nothing else.
- **Limits from outside.** Before anything of the person is sent, the kernel's limits on the process are set and read back: no open files, no new processes, no written files. A small starter sets the system call filter where the kernel has one. Without the filter the wall is weaker, and the settings say so.
- **Only where the sandbox does not work.** The sandbox can do more, so it always comes first. The administrator can switch the shell off.
- **It tries itself out at each start,** including tries to open a file, to connect and to start a program, which must fail. If anything is not as expected, it is not offered.
- **It was attacked before it was offered.** 34 ways out are tried through the real server, by Python code and by a program that has already been taken over, and also with the kernel's limits as the only wall. The same program sends the server hostile messages. None of it may reach a listener, a private socket or a file of the server, and the next command must work.
- **The model is told what works.** The tool has only `command` and `reason` there, and the instructions ask the model to say what it could not check, instead of asking it to run the project's tests. A conversation that began in the sandbox keeps its longer definition, and is answered with what to do instead.
- **The person is told where a command ran:** beside the permissions, on the card that asks, and at each step.

Pyodide is under the MPL 2.0 and is used unchanged.

The words for people are "a strong guard rail, not a guarantee". Against machine code that breaks out of the interpreter and of Deno, only the kernel's limits and the filter stand.

**Not known yet:** whether the limits hold on the kernel of a real NAS. The self-check decides there.

Checked by `tests/unit/agents/built-in-words.test.ts`, `packages/core/src/workspace/engines/built-in.test.ts`, `tests/security/built-in.test.ts`, `tests/security/python.test.ts`, `tests/security/engine-attacks.test.ts` and `tests/e2e/commands.spec.ts`.
