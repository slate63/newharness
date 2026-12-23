---
name: presentations
description: Creates and reads PowerPoint presentations (.pptx). Use when the user wants slides, a deck or a presentation, or gives you a .pptx.
license: Apache-2.0
---

# Presentations

Use Python with `python-pptx`, which is installed. Save the result in /workspace and tell the user its name.

## Create

1. Plan the story first: one idea per slide, and a title that states the point ("Sales grew 12% in March", not "Sales").
2. Write `/workspace/deck.json`:

```json
{
  "title": "Deck title", "subtitle": "Who and when",
  "slides": [
    {"title": "One clear point", "bullets": ["At most five", "Short lines"], "notes": "What to say"},
    {"title": "Two sides", "left": ["..."], "right": ["..."], "left_title": "Before", "right_title": "After"},
    {"title": "Numbers", "table": [["Month", "Sales"], ["Jan", "10"], ["Feb", "14"]]},
    {"title": "Trend", "chart": {"type": "bar", "categories": ["Jan", "Feb"], "series": {"Sales": [10, 14]}}},
    {"section": "Next part"}
  ]
}
```

3. Run `python3 /skills/presentations/scripts/build.py /workspace/deck.json /workspace/<name>.pptx`. It warns about slides with too much text: shorten them and run it again.

`chart.type` is `bar`, `column`, `line` or `pie`. A slide may also have `"image": "/workspace/picture.png"`.

## Read

`python3 /skills/presentations/scripts/show.py <file.pptx>` prints every slide's text and notes.

## Edit

Open with `pptx.Presentation(path)`, change text inside existing runs so the look is kept, and save under a new name unless the user asked to replace the file.

## To PDF

If the user wants a PDF with the same layout, say: "I can take over the text and tables, not the exact layout." That needs an office program, which is not here. Then use the skill `pdf-files`.
