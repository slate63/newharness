"""Turns simple Markdown into a PDF."""
import re
import sys
from html import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import ListFlowable, ListItem, PageBreak, Paragraph, Preformatted, SimpleDocTemplate, Spacer, Table, TableStyle

for name, file in (("Body", "DejaVuSans"), ("Body-Bold", "DejaVuSans-Bold"), ("Mono", "DejaVuSansMono")):
    pdfmetrics.registerFont(TTFont(name, f"/usr/share/fonts/truetype/dejavu/{file}.ttf"))
pdfmetrics.registerFontFamily("Body", normal="Body", bold="Body-Bold", italic="Body", boldItalic="Body-Bold")
body = ParagraphStyle("body", fontName="Body", fontSize=10, leading=15, spaceAfter=7, alignment=TA_LEFT)
code = ParagraphStyle("code", fontName="Mono", fontSize=8.5, leading=12, backColor=colors.HexColor("#F1F4F3"), borderPadding=6, spaceBefore=4, spaceAfter=10)


def heading(level):
    size = {1: 20, 2: 15, 3: 12}.get(level, 11)
    return ParagraphStyle(f"h{level}", parent=body, fontName="Body-Bold", fontSize=size, leading=size * 1.3, spaceBefore=size * 0.7, spaceAfter=size * 0.4)


def inline(text):
    text = escape(text, quote=False)
    text = re.sub(r"`([^`]+)`", r'<font name="Mono">\1</font>', text)
    text = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", text)
    text = re.sub(r"(?<!\*)\*([^*\s][^*]*)\*", r"<i>\1</i>", text)
    return re.sub(r"\[([^\]]+)\]\((https?://[^)\s]+)\)", r'<link href="\2" color="#0B6B5D">\1</link>', text)


lines = open(sys.argv[1], encoding="utf-8").read().splitlines()
story, index = [], 0
title = next((line.lstrip("# ") for line in lines if line.startswith("# ")), "Document")
while index < len(lines):
    line = lines[index]
    if match := re.match(r"(#{1,6})\s+(.*)", line):
        story.append(Paragraph(inline(match.group(2)), heading(len(match.group(1)))))
    elif line.startswith("```"):
        block = []
        index += 1
        while index < len(lines) and not lines[index].startswith("```"):
            block.append(lines[index])
            index += 1
        story.append(Preformatted("\n".join(block), code))
    elif re.fullmatch(r"\s*(-{3,}|\*{3,})\s*", line):
        story.append(PageBreak())
    elif line.lstrip().startswith("|") and index + 1 < len(lines) and re.fullmatch(r"\s*\|?[\s:|-]+\|?\s*", lines[index + 1]):
        rows = []
        while index < len(lines) and lines[index].lstrip().startswith("|"):
            if not re.fullmatch(r"\s*\|?[\s:|-]+\|?\s*", lines[index]):
                rows.append([cell.strip() for cell in lines[index].strip().strip("|").split("|")])
            index += 1
        width = len(rows[0])
        data = [[Paragraph(inline(f"**{c}**" if n == 0 and c else c), body) for c in (row + [""] * width)[:width]] for n, row in enumerate(rows)]
        table = Table(data, colWidths=[170 * mm / width] * width, repeatRows=1)
        table.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#B9C4C1")), ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#E3EAE8")), ("VALIGN", (0, 0), (-1, -1), "TOP")]))
        story += [table, Spacer(1, 10)]
        continue
    elif match := re.match(r"\s*([-*+]|\d+[.)])\s+", line):
        numbered = match.group(1)[0].isdigit()
        items = []
        while index < len(lines) and (item := re.match(r"\s*([-*+]|\d+[.)])\s+(.*)", lines[index])):
            items.append(ListItem(Paragraph(inline(item.group(2)), ParagraphStyle("item", parent=body, spaceAfter=2))))
            index += 1
        story += [ListFlowable(items, bulletType="1" if numbered else "bullet", bulletFontName="Body", bulletFontSize=9, leftIndent=16), Spacer(1, 6)]
        continue
    elif line.strip():
        text = [line.strip()]
        while index + 1 < len(lines) and lines[index + 1].strip() and not re.match(r"\s*([-*+#|]|\d+[.)]\s|```)", lines[index + 1]):
            index += 1
            text.append(lines[index].strip())
        story.append(Paragraph(inline(" ".join(text)), body))
    index += 1


def footer(canvas, document):
    canvas.setFont("Body", 8)
    canvas.setFillColor(colors.HexColor("#5A6864"))
    canvas.drawRightString(A4[0] - 20 * mm, 10 * mm, str(document.page))


SimpleDocTemplate(sys.argv[2], pagesize=A4, title=title, leftMargin=20 * mm, rightMargin=20 * mm, topMargin=18 * mm, bottomMargin=18 * mm).build(story or [Spacer(1, 1)], onFirstPage=footer, onLaterPages=footer)
print(f"Wrote {sys.argv[2]}")
