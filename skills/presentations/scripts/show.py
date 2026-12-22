"""Prints a presentation's text, slide by slide."""
import sys

from pptx import Presentation

for number, slide in enumerate(Presentation(sys.argv[1]).slides, 1):
    print(f"## Slide {number}")
    for shape in slide.shapes:
        if shape.has_text_frame and shape.text_frame.text.strip():
            print(shape.text_frame.text)
        if shape.has_table:
            for row in shape.table.rows:
                print("| " + " | ".join(cell.text for cell in row.cells) + " |")
        if shape.has_chart:
            print("[chart]")
    if slide.has_notes_slide and slide.notes_slide.notes_text_frame.text.strip():
        print(f"Notes: {slide.notes_slide.notes_text_frame.text}")
