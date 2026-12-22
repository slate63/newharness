"""Checks a skill draft against the Agent Skills format."""
import pathlib
import re
import sys

folder = pathlib.Path(sys.argv[1])
problems = []
file = folder / "SKILL.md"
if not file.is_file():
    sys.exit(f"There is no SKILL.md in {folder}")
text = file.read_text(encoding="utf-8")
match = re.match(r"---\n(.*?)\n---\n(.*)", text, re.S)
if not match:
    sys.exit("SKILL.md must begin with a header between two lines of ---")
header, body = match.groups()
fields = dict(re.findall(r"^([\w-]+):[ \t]*(.*)$", header, re.M))
name = fields.get("name", "").strip("\"' ")
description = fields.get("description", "").strip("\"' ")
if not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", name) or len(name) > 64:
    problems.append(f'name "{name}": use up to 64 lowercase letters, digits and single dashes')
if name != folder.name:
    problems.append(f'name "{name}" must equal the folder name "{folder.name}"')
if not description:
    problems.append("description is missing")
elif len(description) > 1024:
    problems.append("description is over 1,024 characters")
elif "use when" not in description.lower():
    problems.append('description should say when to use the skill: "Use when ..."')
if re.search(r"^description:\s*[^\"'>|].*: ", header, re.M):
    problems.append("put the description in double quotes, because it contains a colon")
if len(body.splitlines()) > 500:
    problems.append("the instructions are over 500 lines; move detail into other files")
if len(body.strip()) < 20:
    problems.append("the instructions are empty")
for path in re.findall(r"(?:\$\{CLAUDE_SKILL_DIR\}|/skills/" + re.escape(name) + r")/([\w./-]+)", body):
    if not (folder / path.rstrip(".")).exists():
        problems.append(f"the instructions mention {path}, which does not exist")
print("\n".join(f"- {p}" for p in problems) if problems else "OK")
sys.exit(1 if problems else 0)
