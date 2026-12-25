# Releasing

What is released is one Docker image, for 64-bit Intel and AMD computers. Nothing has been released yet: every package has the version 0.1.0, and there is no tag.

[Publishing the image](../administration.md#publishing-the-image) has the steps for the owner of the repository. This page explains what happens behind them.

## The tags of the image

GitHub builds the image and puts it in its own registry, as `ghcr.io/<owner>/<repository>-server`.

| Tag | Made from | When |
|---|---|---|
| `edge` | The newest `main` | At each push to `main`, and each Monday |
| `1.2.3`, `1.2`, `latest` | The git tag `v1.2.3` | When that tag is pushed |

The build on Mondays is there for the system's packages. It takes the newest security fixes of Ubuntu although our code has not changed.

## What the workflow does

`.github/workflows/image.yml`:

1. It runs all tests, by calling `test.yml`. If one fails, nothing is published.
2. For a git tag it checks that the tag is `v` and the version in `apps/server/package.json`. If they differ, it stops.
3. It builds the image without a cache, from freshly fetched base images.
4. It pushes the image with the token that GitHub gives to the run. No other secret is needed.
5. When the repository is public, it adds a signed statement of where the image was built, which anybody can check.

Started by hand from another branch, it only runs the tests.

## How the image is built

`apps/server/Dockerfile` has several stages, and only the last is published:

| Stage | What it makes |
|---|---|
| Build | Installs the packages exactly as in the lock file, builds the interface and the built-in shell, then keeps only what is needed to run |
| Engine | Fetches Deno, Pyodide and the Python packages of the built-in shell, and checks each against a hash |
| Helpers | Compiles the small C programs of `apps/server` |
| Last | Ubuntu 26.04 with PostgreSQL 18, bubblewrap, Python, git and the parts from above |

`.dockerignore` keeps out what does not belong in it, such as `node_modules`, local data, `.env` files, certificates and the unfinished desktop app.

The README files of the packages are copied along with the code. They change nothing in the image but its size.

## Versions

- A version has three numbers: `1.2.3`. The version in `apps/server/package.json` is the one that counts. The server shows it in **Server settings** and at `/health`.
- A server cannot go back after an upgrade that changed the database. Say so in the notes of a release that contains a migration.
- The protocol has [a number of its own](protocol.md#versions). It changes only when open pages or programs would break.

## Before a release

Nothing enforces this list except the first point. It is there to go through.

1. All tests are green on `main`. The workflow runs them again. Look at the last nightly run too.
2. The container scripts that cover what changed have been run. See [Testing](testing.md#the-container-scripts).
3. An upgrade from the version before has been tried on a copy of real data.
4. The guides describe what is in this version.
5. `THIRD_PARTY_NOTICES.md` is complete.
6. The repository has no open security alerts.

Then follow [Publishing the image](../administration.md#publishing-the-image).

## Other people's work

The project is under the Apache License 2.0. The image contains much that others wrote, and their licences ask for notices.

- **`THIRD_PARTY_NOTICES.md`** lists every component and its licence, in a section for each part of the product. Add an entry in the same change that adds the dependency.
- **Licence texts in the image** are under `/usr/share/doc`. Those of Ubuntu's packages come with the packages. Those of what we fetch ourselves are in the folder `licences/` and are copied to `/usr/share/doc/newharness`. If you add something that is fetched in the Dockerfile, add its text there.
- **Files based on other work** have a section of their own in the notices. Name the file, the source and the licence.
- **A dependency with a copyleft licence** needs the maintainer's word first.

## Keeping up to date

Dependabot looks each Monday for new versions of the npm packages, the base images and the GitHub actions, and opens pull requests. Small updates of npm packages come together in one. A new main version of Node is left out and is done by hand.

The actions in the workflows are named by the id of a commit and not by a version, so that nobody can put other code behind a name. Keep it that way when you add one.

What Dependabot does not see has to be looked at by hand: Deno, Pyodide and the Python packages of the built-in shell, in `packages/engine/fetch-runtime.ts` and `packages/engine/wheels.json`, and the two Python packages that the Dockerfile names with a version.
