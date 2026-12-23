---
name: word-documents
description: Creates, reads and edits Word documents (.docx). Use when the user wants a Word file, a report, letter or memo as a document, or gives you a .docx.
license: Apache-2.0
---

# Word documents

Use Python with `python-docx`, which is installed. Save the result in /workspace and tell the user its name.

## Create

For ordinary documents, write the text as Markdown and convert it:

1. Write `/workspace/draft.md`. Supported: `#` headings, paragraphs, `-` and `1.` lists, `**bold**`, `*italic*`, tables with `|`, and `---` for a page break.
2. Run `python3 /skills/word-documents/scripts/from_markdown.py /workspace/draft.md /workspace/<name>.docx`.
3. Run `python3 /skills/word-documents/scripts/show.py /workspace/<name>.docx` and check that the text is complete.

For anything special (headers, images, forms), write your own script with `docx.Document()`. Use the built-in styles: `Title`, `Heading 1`, `List Bullet`, `List Number`, `Table Grid`.

## Read

`python3 /skills/word-documents/scripts/show.py <file.docx>` prints the text with styles and tables.

## Edit

Open the file with `docx.Document(path)`, change `run.text` inside `paragraph.runs` so formatting is kept, and save under a new name unless the user asked to replace the file. Then run `show.py` to check.

## To PDF

If the user wants a PDF with the same layout, say: "I can take over the text and tables, not the exact layout." That needs an office program, which is not here. Then use the skill `pdf-files`.
