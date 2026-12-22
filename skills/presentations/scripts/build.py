"""Builds a clean 16:9 deck from a JSON outline."""
import json
import sys

from pptx import Presentation
from pptx.chart.data import CategoryChartData
from pptx.dml.color import RGBColor
from pptx.enum.chart import XL_CHART_TYPE, XL_LEGEND_POSITION
from pptx.enum.shapes import MSO_SHAPE
from pptx.enum.text import MSO_ANCHOR
from pptx.util import Inches, Pt

INK, MUTED, ACCENT = RGBColor(0x1B, 0x26, 0x24), RGBColor(0x5A, 0x68, 0x64), RGBColor(0x0B, 0x6B, 0x5D)
CHARTS = {"bar": XL_CHART_TYPE.BAR_CLUSTERED, "column": XL_CHART_TYPE.COLUMN_CLUSTERED, "line": XL_CHART_TYPE.LINE_MARKERS, "pie": XL_CHART_TYPE.PIE}
outline = json.load(open(sys.argv[1], encoding="utf-8"))
deck = Presentation()
deck.slide_width, deck.slide_height = Inches(13.333), Inches(7.5)
warnings = []


def text(slide, left, top, width, height, lines, size, color=INK, bold=False, bullets=False, anchor=MSO_ANCHOR.TOP, placeholder=None):
    box = placeholder or slide.shapes.add_textbox(Inches(left), Inches(top), Inches(width), Inches(height))
    box.left, box.top, box.width, box.height = Inches(left), Inches(top), Inches(width), Inches(height)
    frame = box.text_frame
    frame.word_wrap, frame.vertical_anchor = True, anchor
    for index, line in enumerate(lines):
        paragraph = frame.paragraphs[0] if index == 0 else frame.add_paragraph()
        run = paragraph.add_run()
        run.text = ("•  " if bullets else "") + str(line)
        run.font.size, run.font.bold, run.font.color.rgb, run.font.name = Pt(size), bold, color, "Calibri"
        paragraph.space_after = Pt(size * 0.5)


def new_slide(title, size=30, top=0.5, height=1.0):
    slide = deck.slides.add_slide(deck.slide_layouts[5])
    text(slide, 0.7, top, 11.9, height, [title], size, bold=True, anchor=MSO_ANCHOR.MIDDLE, placeholder=slide.shapes.title)
    return slide


def bar(slide, left, top, width, height):
    shape = slide.shapes.add_shape(MSO_SHAPE.RECTANGLE, Inches(left), Inches(top), Inches(width), Inches(height))
    shape.fill.solid()
    shape.fill.fore_color.rgb = ACCENT
    shape.line.fill.background()


cover = new_slide(outline.get("title", "Untitled"), 44, 2.4, 1.6)
bar(cover, 0.8, 4.15, 1.4, 0.07)
if outline.get("subtitle"):
    text(cover, 0.7, 4.4, 11.9, 0.8, [outline["subtitle"]], 20, MUTED)

for number, item in enumerate(outline.get("slides", []), 2):
    if "section" in item:
        slide = new_slide(item["section"], 36, 2.9, 1.4)
        bar(slide, 0.8, 4.35, 1.4, 0.07)
        continue
    slide = new_slide(item.get("title", ""))
    if len(item.get("title", "")) > 80:
        warnings.append(f"slide {number}: the title is long")
    for key in ("bullets", "left", "right"):
        lines = item.get(key, [])
        if len(lines) > 6 or sum(len(str(line)) for line in lines) > 480:
            warnings.append(f"slide {number}: {key} has too much text")
    visual = next((key for key in ("chart", "table", "image") if item.get(key)), None)
    if item.get("left") or item.get("right"):
        for key, left in (("left", 0.8), ("right", 6.9)):
            if item.get(f"{key}_title"):
                text(slide, left, 1.7, 5.6, 0.6, [item[f"{key}_title"]], 20, ACCENT, True)
            text(slide, left, 2.3, 5.6, 4.4, item.get(key, []), 18, bullets=True)
    elif item.get("bullets"):
        text(slide, 0.8, 1.8, 5.0 if visual else 11.7, 4.9, item["bullets"], 18 if visual else 22, bullets=True)
    left, width = (6.2, 6.4) if item.get("bullets") else (0.8, 11.7)
    if visual == "table":
        rows = item["table"]
        table = slide.shapes.add_table(len(rows), len(rows[0]), Inches(left), Inches(1.9), Inches(width), Inches(min(4.8, 0.45 * len(rows)))).table
        for r, row in enumerate(rows):
            for c, value in enumerate(row[: len(rows[0])]):
                cell = table.cell(r, c)
                cell.text = str(value)
                cell.text_frame.paragraphs[0].font.size = Pt(14)
                if r == 0:
                    cell.fill.solid()
                    cell.fill.fore_color.rgb = ACCENT
        if len(rows) > 11:
            warnings.append(f"slide {number}: the table has too many rows")
    elif visual == "chart":
        data = CategoryChartData()
        data.categories = item["chart"]["categories"]
        for name, values in item["chart"]["series"].items():
            data.add_series(name, values)
        chart = slide.shapes.add_chart(CHARTS[item["chart"].get("type", "column")], Inches(left), Inches(1.8), Inches(width), Inches(5.0), data).chart
        chart.has_legend = len(item["chart"]["series"]) > 1 or item["chart"].get("type") == "pie"
        if chart.has_legend:
            chart.legend.position, chart.legend.include_in_layout = XL_LEGEND_POSITION.BOTTOM, False
    elif visual == "image":
        picture = slide.shapes.add_picture(item["image"], Inches(left), Inches(1.8))
        scale = min(Inches(width) / picture.width, Inches(5.0) / picture.height)
        picture.width, picture.height = int(picture.width * scale), int(picture.height * scale)
    if item.get("notes"):
        slide.notes_slide.notes_text_frame.text = item["notes"]

deck.save(sys.argv[2])
print(f"Wrote {sys.argv[2]} with {len(deck.slides)} slides")
for warning in warnings:
    print(f"WARNING {warning}")
