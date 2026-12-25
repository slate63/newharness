# Plugins

A plugin brings several things at once: skills, helpers, things that happen at [fixed points](hooks.md) and MCP servers. You find yours under **Settings**, **Plugins**.

## Add one

- **Add a file** takes a `.zip`, `.tar` or `.tar.gz` of at most 50 MB and 2,000 files.
- **Add by address** takes the address of a repository, such as `https://github.com/acme/review-kit`. A branch, a tag or a folder works too: `https://github.com/acme/tools#v2` or `https://github.com/acme/tools/tree/v2/review-kit`. So does the address of a `.zip` file.

Your administrator decides which hosts can be reached. Where one is not listed, download the file and add it.

You then see everything the plugin brings, before anything is installed. What can act by itself stands first. **Show** opens the whole text of a part. **Install** asks for your password and installs exactly what you saw, even if the repository has changed in the meantime.

## What becomes of the parts

| Part | After installing |
|---|---|
| Skill | It is on, and is called `plugin:skill`. Commands that it runs while loading wait for you. |
| Command | A skill that only you can start, with `/plugin:command`. |
| Helper | Off until you looked at it and switched it on. |
| At a fixed point | Off until you agreed to exactly what it does. |
| MCP server | It asks for the values it needs, and starts only after you agreed. An MCP server that is a program needs the sandbox or a runner. |

Anything else is listed under **Not used here**. Under **What it brings** each part has a link to the place where you switch it on or look at it.

## Newer versions

**Look for a newer version** only looks. If there is one, you see which parts are new, changed, removed or the same, and both texts of a changed part. Nothing is ever installed by itself. You can have the app look once a week; then the plugin shows that there is a newer version.

After an update, what you agreed to stays only where nothing changed. An MCP server that runs a file of the plugin always asks again. For 30 days you can go back to the version before, with everything you had agreed to in it.

## Switch off or remove

The switch takes all parts away at once, and its MCP servers stop. Removing names what goes, also the saved keys of its MCP servers.

## For everyone

An administrator can install a plugin for everyone on the server. Each person still agrees to what acts by itself, gives values of their own and can switch the plugin off for themselves. Only an administrator can update or remove it.

## Lists of plugins

A repository can hold a list of plugins, in `.agents/plugins/marketplace.json` or `.claude-plugin/marketplace.json`. **Add a list** takes its address. None is built in. You can keep up to 20 lists, each with at most 500 plugins. A list is read again when you open it, at most once an hour. Some plugins are installed by running a program. This app does not do that, and says so beside them.

## Make one

A plugin is a folder with some of these:

```
skills/review/SKILL.md     a skill
commands/ship.md           a command
agents/security.md         a helper
hooks/hooks.json           things at fixed points
.mcp.json                  MCP servers
.claude-plugin/plugin.json its name, version and author
```

The name `helper` is taken by the app, so a plugin cannot have it.

The layout of [agent-plugins.org](https://agent-plugins.org/) works too. Commands and programs see the files of the plugin at `/plugins/<name>`, for reading only. `${PLUGIN_ROOT}` stands for that folder.
