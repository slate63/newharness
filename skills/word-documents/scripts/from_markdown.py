"""Turns simple Markdown into a Word document."""
import re
import sys

from docx import Document
from docx.enum.text import WD_BREAK
from docx.shared import Pt


def add_text(paragraph, text):
    for part in re.split(r"(\*\*.+?\*\*|\*[^*\s][^*]*\*|`[^`]+`)", text):
        if part.startswith("**") and part.endswith("**") and len(part) > 4:
            paragraph.add_run(part[2:-2]).bold = True
        elif part.startswith("`") and part.endswith("`") and len(part) > 2:
            paragraph.add_run(part[1:-1]).font.name = "Courier New"
        elif part.startswith("*") and part.endswith("*") and len(part) > 2:
            paragraph.add_run(part[1:-1]).italic = True
        elif part:
            paragraph.add_run(re.sub(r"\[([^\]]+)\]\((\S+?)\)", r"\1 (\2)", part))


def cells(line):
    return [cell.strip() for cell in line.strip().strip("|").split("|")]


source, target = sys.argv[1:3]
lines = open(source, encoding="utf-8").read().splitlines()
document = Document()
document.styles["Normal"].font.name = "Calibri"
document.styles["Normal"].font.size = Pt(11)
index, first_heading = 0, True
while index < len(lines):
    line = lines[index]
    heading = re.match(r"(#{1,6})\s+(.*)", line)
    if not line.strip():
        pass
    elif heading:
        level = len(heading.group(1))
        document.add_heading(re.sub(r"[*`]", "", heading.group(2)), 0 if first_heading and level == 1 else min(level, 9))
        first_heading = False
    elif re.fullmatch(r"\s*(-{3,}|\*{3,})\s*", line):
        document.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
    elif line.lstrip().startswith("|") and index + 1 < len(lines) and re.fullmatch(r"\s*\|?[\s:|-]+\|?\s*", lines[index + 1]):
        rows = [cells(line)]
        index += 2
        while index < len(lines) and lines[index].lstrip().startswith("|"):
            rows.append(cells(lines[index]))
            index += 1
        table = document.add_table(rows=0, cols=len(rows[0]), style="Table Grid")
        for number, row in enumerate(rows):
            out = table.add_row().cells
            for column, text in enumerate(row[: len(rows[0])]):
                add_text(out[column].paragraphs[0], f"**{text}**" if number == 0 and text else text)
        document.add_paragraph()
        continue
    elif item := re.match(r"(\s*)([-*+]|\d+[.)])\s+(.*)", line):
        style = "List Number" if item.group(2)[0].isdigit() else "List Bullet"
        if len(item.group(1)) >= 2:
            style += " 2"
        add_text(document.add_paragraph(style=style), item.group(3))
    elif line.startswith(">"):
        add_text(document.add_paragraph(style="Intense Quote"), line.lstrip("> "))
    else:
        text = [line.strip()]
        while index + 1 < len(lines) and lines[index + 1].strip() and not re.match(r"\s*([-*+#>|]|\d+[.)]\s)", lines[index + 1]):
            index += 1
            text.append(lines[index].strip())
        add_text(document.add_paragraph(), " ".join(text))
    index += 1
document.save(target)
print(f"Wrote {target}")
