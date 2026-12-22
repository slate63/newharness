"""Reads and rearranges PDF pages."""
import json
import sys

from pypdf import PdfReader, PdfWriter


def numbers(text, count):
    pages = []
    for part in text.split(","):
        first, _, last = part.partition("-")
        pages += range(int(first), int(last or (count if part.endswith("-") else first)) + 1)
    wrong = [page for page in pages if not 1 <= page <= count]
    if wrong:
        sys.exit(f"There are only {count} pages; asked for {wrong[0]}")
    return [page - 1 for page in pages]


def save(writer, path):
    with open(path, "wb") as file:
        writer.write(file)
    print(f"Wrote {path} with {len(writer.pages)} pages")


action, *rest = sys.argv[1:]
if action == "merge":
    writer = PdfWriter()
    for path in rest[1:]:
        writer.append(path)
    save(writer, rest[0])
    sys.exit()
reader = PdfReader(rest[0])
count = len(reader.pages)
if action == "text":
    for index in numbers(rest[1], count) if len(rest) > 1 else range(count):
        print(f"## Page {index + 1}\n{reader.pages[index].extract_text()}")
elif action == "info":
    box = reader.pages[0].mediabox
    print(f"{count} pages, first page {float(box.width):.0f} x {float(box.height):.0f} points, title {reader.metadata.title if reader.metadata else None}")
    for name, field in (reader.get_fields() or {}).items():
        print(f"field {name}: {field.get('/FT')} value {field.get('/V')!r}")
elif action == "take":
    writer = PdfWriter()
    for index in numbers(rest[1], count):
        writer.add_page(reader.pages[index])
    save(writer, rest[2])
elif action == "rotate":
    writer = PdfWriter(clone_from=reader)
    for index in numbers(rest[1], count):
        writer.pages[index].rotate(int(rest[2]))
    save(writer, rest[3])
elif action == "fill":
    writer = PdfWriter(clone_from=reader)
    values = json.load(open(rest[1], encoding="utf-8"))
    for page in writer.pages:
        writer.update_page_form_field_values(page, values, auto_regenerate=False)
    save(writer, rest[2])
else:
    sys.exit(f"Unknown action {action}")
