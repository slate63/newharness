# The interface

What people see in the browser: a React app, built with Vite and served by the server. It is the only interface code in the project.

**Entry points**

- `src/main.tsx` starts the app, and `src/app.tsx` holds its frame.
- `src/protocol-client.ts` is the one connection to the server. `src/state/calls.ts` is what the rest uses to call a method.
- `src/state/` holds what the pages share, `src/settings/` the settings pages, `src/strings/en/` all texts.
- `src/viewer/` is built apart and runs in the frame of a side-panel item. `src/worker/` is the service worker.

**What it may not do**

- Open a connection anywhere but in `protocol-client.ts`. The service worker and the preview have narrow exceptions.
- Import a package other than `protocol` and `documents`, or anything of Node.
- Run a script that a model wrote. Such pages are shown in a frame without an origin.
- Hold a text in a component. Texts belong in the strings.

**Work on it** with `pnpm dev:web`, as [CONTRIBUTING.md](../../CONTRIBUTING.md) describes.

More: [Architecture](../../docs/development/architecture.md), [Extending](../../docs/development/extending.md#a-settings-page).
