---
name: pdf-files
description: Creates PDF files, reads their text, and merges, splits, rotates or fills them in. Use when the user wants a PDF or gives you a .pdf.
license: Apache-2.0
---

# PDF files

`pypdf` and `reportlab` are installed. Save results in /workspace and tell the user the file name.

## Create

1. Write the text as Markdown in `/workspace/draft.md`: `#` headings, paragraphs, `-` and `1.` lists, `**bold**`, `*italic*`, tables with `|`, `---` for a page break.
2. Run `python3 /skills/pdf-files/scripts/from_markdown.py /workspace/draft.md /workspace/<name>.pdf`.
3. Check it with `python3 /skills/pdf-files/scripts/pages.py text /workspace/<name>.pdf`.

For special layouts write your own `reportlab` script.

## Read and change

Every command is `python3 /skills/pdf-files/scripts/pages.py <action> ...`:

- `text <in.pdf> [pages]`: print the text. `pages` looks like `1-3,7`.
- `info <in.pdf>`: page count, size, title and form fields.
- `merge <out.pdf> <a.pdf> <b.pdf> ...`
- `take <in.pdf> <pages> <out.pdf>`: keep only these pages, in this order.
- `rotate <in.pdf> <pages> <degrees> <out.pdf>`
- `fill <in.pdf> <values.json> <out.pdf>`: fill in form fields. `info` lists their names.

If `text` prints nothing, the PDF is a scan. Say so: there is no text recognition here.
