# Skills

A skill holds instructions for one kind of task. The assistant loads one when it fits, or you start it by typing `/` and its name.

**Your skills** lists what you have, in groups: **Yours**, **From projects**, **From plugins** and **Included with NewHarness**.

## Finding skills

**Skills**, **Discover** lists skills that other people wrote. The list ships with the app, so opening it asks nobody. The skills themselves belong to their authors and come from their repositories. Being listed is no guarantee.

1. Press **Look**. Now the server fetches the skill from its git host and shows all of it: every file, the repository, the version and the licence.
2. Read it. The assistant will do what the skill says.
3. Choose whether it is for all conversations or for one project, and press **Install**. This needs your password. You get exactly the files you saw, also when the author changed them meanwhile.

The list has more than 40 skills, for writing, thinking, learning, design and coding. A listed skill is one exact version. We looked through it before listing it, and its notes say what to know, for example that it is for agent work only. None has been tried on a model yet. A change by its author reaches you through this list only with a new version of the app.

**From an address** takes any repository on GitHub, GitLab, Forgejo or Gitea, a folder in one such as `https://github.com/owner/name/tree/main/skills`, or the address of a `SKILL.md`. If the repository has several skills, you choose. **Keep as a source** remembers it under **Your sources**, up to 50. Only you see them. For a private repository, save the git host in the settings first.

The administrator decides which git hosts members can reach, with the list of hosts in the server settings. Adding and updating fetched skills is written to the audit log, with the repository and the version.

What is not opened:

- a repository over 100 MB, or with more than 20,000 files. Download the skill's folder and upload it instead;
- a skill that holds a link to another file, because part of it could be missing;
- folders whose names begin with a dot, unless you give their address.

If the skill has no licence of its own, that of its repository is added to it. If there is none at all, a warning says so.

### Newer versions

**Look for newer versions** on **Your skills** asks the git hosts about every skill you fetched, those of your projects too. Nothing looks by itself. A skill with a newer version gets a badge, and **See the newer version** on its page shows what is new, changed or removed, with both texts. Your copy stays as it is until you press **Update**.

A skill from our list follows the list. **Follow the author's newest version instead** changes that, and then you read the author's changes yourself. Uploading a skill of the same name ends it: the app forgets where the old one came from.

## Adding one of your own

On **Your skills**, or on the page of a project for that project alone:

- **Write a new skill** asks for a name, for what it does and when to use it, and for the instructions. The assistant decides from the description when to load it. If you leave the instructions empty, you begin with a template.
- **Upload a file** takes a `.zip` or `.skill` archive, or a single `SKILL.md`.
- **Upload a folder** takes a folder with a `SKILL.md` in it.

A name has up to 64 lowercase letters, digits and single dashes. A skill can have at most 50 MB and 2,000 files. You see everything it holds before you press **Install**, which needs your password.

The assistant can write a skill too. Its draft stands in the chat with a button **Install skill**, and nothing is installed before you press it.

## The page of a skill

- The switch turns it on and off. **Pin** lists it for the model first.
- **Warnings** names what to look at, such as tools it asks for that this app does not have.
- **Commands it runs while loading** shows commands that run each time the skill loads. Until you press **Let these commands run**, it loads without them.
- When two skills have the same name, only one is used. The other says which one hides it.
- **Uninstall** deletes its files. Conversations that used it keep what they already loaded.

## Skills in a chat

**Skills in this chat**, in the meter for the model's window, shows which ones the assistant follows. **Stop following** ends one at once, and its room is freed at the next compact. **Switch** sends your last message again with another skill. When the assistant follows none and up to three may fit your last message, their names are offered as buttons.

## Skills that run apart

Some skills say `context: fork` at the top of their `SKILL.md`. In agent work a helper does such a skill. The helper sees the skill's instructions, what you wrote after its name and your last message, and nothing else of the conversation. The conversation gets only its report, so a long task does not fill the model's window.

- Start it with `/name`, and the helper begins at once, without waiting for the model to choose the skill.
- The helper asks for permission like any other, and works in the same workspace with the same rights.
- Files you attach to the message do not reach the helper. Put them in the workspace and name them.
- In a chat, in plan mode and inside another helper there is no helper to hand it to. The skill then runs in the conversation, as any other skill.

Three more lines at the top of the file count for these skills only:

| Line | What it does |
|---|---|
| `agent` | Which helper does it: `explore` or `plan` for one that only looks, or `scout`, `builder`, `checker`, `reviewer` or `joiner`. Anything else is a builder. |
| `model` | `inherit` (the usual), `main`, `utility`, or a connection and a model such as `Office/qwen3`. When it is not available, the helper takes the model of the work, and the report says so. |
| `effort` | `off`, `low`, `medium` or `high`. `xhigh` and `max` count as high. |

## Offer a skill to others

Once the administrator has switched on [sharing](shares.md), **Offer to others** on the page of a skill you added lets everybody on the server add a copy of it. The skill can have at most 5 MB as a zip file.

It works as for [helpers](helpers.md#offer-a-helper-to-others), with two differences:

- Adding a skill, and taking a newer version, shows all its files and asks for your password, as installing one does.
- A skill that an administrator offers to everybody also stands under **Offered by others**, and nobody has it until they add it.

A skill of yours with the same name is never replaced. Uninstall it first.
