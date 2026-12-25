# Security

## Reporting a problem

Please report it privately, not in a public issue.

On the project's GitHub page open **Security**, then **Report a vulnerability**. Only the maintainers can read what you send there.

If that button is missing, private reporting is not switched on. Open a public issue that says only that you would like to report a security problem, without any details, and wait for a private way to be offered.

It helps to include:

- the version (Server settings shows it, and so does `/health`),
- how the server is reached: this machine only, a private network, or a proxy,
- what you did and what happened, and what someone could gain from it.

Please try things only on a server you run. Leave out other people's data, and remove your own from logs and screenshots.

There is no bug bounty and no promised response time.

**For the owner of the repository:** private vulnerability reporting is off until you switch it on, in the repository's settings under the security section. It is available for public repositories. Switch it on before the repository is made public.

## Which versions

Nothing has been released yet. Until there are releases, only the newest code on the main branch gets fixes.

## What counts

Reports are welcome about anything that breaks these promises:

- Signing in: getting in without an account, getting around the waits after wrong passwords, or using an expired or ended session or API key.
- Separation: one account reading or changing what belongs to another.
- Network: anything leaving the server by a route that is not in [docs/privacy.md](docs/privacy.md), or a request reaching a private address the administrator has not listed.
- Sandbox: a command the model wrote reading or writing outside its folders, or reaching the network without permission. Where the sandbox is not available, a native program running for the model at all, or the [built-in shell](docs/administration.md#the-built-in-shell) reaching a file outside the conversation or the network.
- Browser: something the model wrote acting as the signed-in person, reading the session, or making the browser contact another host.
- Permissions: text in a file, page or MCP server result that causes an action the person did not allow.
- Secrets: saved keys, tokens or header values shown to someone, or written to a log.

## What does not

- The person who runs the server can read what is stored on it. This is stated on the sign-in page.
- A model that gives wrong, rude or unwanted answers, when nothing above is broken.
- Page scripts being switched off outside Chromium 161 and later. That is deliberate.
- Problems in a model program you connect to. Report those to its makers.
- Problems that need changes to the sample Compose file that remove its protections.

The design is described in the [decision records](docs/decisions/), the [administration guide](docs/administration.md) and the [privacy statement](docs/privacy.md). There has been no outside security review yet.
