# 0052: Skills from the repositories of others

Date: 2026-12-24

A person could add a skill only by finding it elsewhere, downloading it and uploading it, and never heard of a newer version. The owner asked for a way to pull skills in, and for a place in the app to find them.

**Skills are fetched from their authors' repositories and not copied into this one.** The fetch goes through the code for git hosts and the network helper, with the administrator's list of hosts. The scan, the password and the bytes that are installed are the same as for an upload, so there is still one way in.

**A short list ships with the app,** `skills/picked.json`. It holds names, a sentence of our own, the repository, one full commit id and the licence, and no text of the skills. Showing it asks nobody. It names exact commits, so an author's account that is taken over changes nothing for those who use the list. A new entry comes with a new version of the app.

The list began with nine skills and has 46 since 2026-12-25, in the same five groups. An entry needs a licence that allows sharing. It must work without a paid service, a key, another product or files outside its folder, and it must not send anything out unasked, bring code from the internet as part of its work or hold a link. The owner chose the new ones, and three of those were left out by these rules. A skill that only mentions another one stays, with a note. We read the files of the new entries at the listed commit. `diagram-design` is the exception: of its several hundred files we read the main instructions, some of its guides and the programs that reach the network or start others, and only searched the rest for risky calls. Fonts and other files that are not text were not examined.

**Everything is started by a click.** The server asks a git host when a person looks at a skill, opens a repository or looks for newer versions. Nothing looks by itself, and nothing is updated without the person seeing the changes and giving their password.

**Neither the model nor an API key can use any of it.** Otherwise a text from outside could bring in instructions that stay.

**A repository is unpacked outside the person's folder,** at most one for each person, and deleted after an hour, when the person closes it, and when the server starts. No link is followed in it. A skill that holds a link is refused, because part of it must not pass for the whole. Links that cannot be unpacked count too, so unpacking now names what it left out.

**Sources belong to one person.** They stand in that person's tables. The audit log, which administrators read, names a fetched skill with its repository and commit when it is added or updated.

Turned down:

- **A public index of skills.** The app would depend on a service the owner does not run, and the index would see what people search for.
- **Copies in this repository.** They grow old, and each needs its licence kept here.
- **All of plugins first.** Hooks and MCP servers of a plugin bring most of the risk. They came beside this (record 0045), with lists of their own under `catalogues.*`. The sources here are repositories to look for single skills in, so they have their own name, `skillSources.*`, and their own table.

**Also changed.** Installing a skill whose folder name another skill uses is refused before the old one of the same name is removed. It was refused after that, and the old one was lost.

What is given up:

- The fetched skills arrive as their authors wrote them, also where a shorter text would suit a small model better.
- An author's change of a listed skill waits until the list changes.
- When a skill gets another name, it cannot be updated. It has to be added again.
- Someone who does not read a skill is not protected from bad advice in it. What it can do stays bounded by the sandbox and the questions before a command.

**Not tried yet:** the listed skills on any model, which a note on each entry says, and real git hosts through the running app. The commits, folders, names and licences were looked up on GitHub.

Checked by `packages/core/src/skill-sources/skill-sources.test.ts` and `tests/unit/server/isolation.test.ts`. Code: `packages/core/src/skill-sources/`, `packages/core/src/skills/library.ts` and `apps/web/src/skills/`.
