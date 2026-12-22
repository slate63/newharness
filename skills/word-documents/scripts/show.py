"""Prints a Word document as text, in order."""
import sys

from docx import Document
from docx.table import Table

document = Document(sys.argv[1])
for block in document.iter_inner_content():
    if isinstance(block, Table):
        for row in block.rows:
            print("| " + " | ".join(cell.text.replace("\n", " ") for cell in row.cells) + " |")
    elif block.text.strip():
        print(f"[{block.style.name}] {block.text}")
