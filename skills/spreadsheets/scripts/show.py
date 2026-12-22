"""Prints the start of each sheet, or of a CSV file."""
import csv
import sys

from openpyxl import load_workbook

arguments = [a for a in sys.argv[1:] if not a.startswith("--")]
path, limit = arguments[0], int(arguments[1]) if len(arguments) > 1 else 30


def line(values):
    return "| " + " | ".join("" if v is None else str(v) for v in values) + " |"


if path.lower().endswith((".csv", ".tsv")):
    with open(path, newline="", encoding="utf-8-sig") as file:
        rows = list(csv.reader(file, delimiter="\t" if path.lower().endswith(".tsv") else ","))
    print(f"{len(rows)} rows")
    for row in rows[:limit]:
        print(line(row))
else:
    book = load_workbook(path, data_only="--formulas" not in sys.argv)
    for ws in book:
        print(f"## {ws.title}: {ws.max_row} rows, {ws.max_column} columns")
        for row in ws.iter_rows(max_row=limit, values_only=True):
            print(line(row))
