---
name: write-a-skill
description: Creates or improves a skill, a reusable set of instructions for one kind of task. Use when the user wants to make, draft, write, fix or package a skill.
license: Apache-2.0
---

# Write a skill

A skill is a folder with a `SKILL.md` and optional files. You write a draft; the user installs it.

1. Settle three things. Ask only for what the conversation does not already answer: what the skill should do, when it should be used, and what a good result looks like.
2. Pick a name: lowercase letters, digits and single dashes, for example `weekly-report`.
3. Create `/workspace/<name>/SKILL.md` in exactly this shape:

```
---
name: weekly-report
description: Writes the weekly report from a list of notes. Use when the user asks for a weekly report or status summary.
---

# Weekly report

1. First step, as an order.
2. Second step.
```

4. Write the description for the model that must choose the skill: what it does, then "Use when" with the words people really say. Under 200 characters is best.
5. Write the instructions as short numbered steps. Give exact commands, file paths and formats. Leave out what any model already knows. Stay under 500 lines.
6. Put fixed work in a script under `<name>/scripts/` and tell the reader to run it, for example `python3 ${CLAUDE_SKILL_DIR}/scripts/make.py <input> <output>`. Use only the Python standard library, Node, or tools already on this server. There is no network.
7. Check it: `python3 /skills/write-a-skill/scripts/check.py /workspace/<name>`. Fix what it reports and run it again until it says OK.
8. Test any script on a small example.
9. Tell the user the draft is ready in `/workspace/<name>` and that they can press "Install skill" to review and add it. You cannot install it yourself.
