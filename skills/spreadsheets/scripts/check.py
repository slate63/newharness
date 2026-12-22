"""Reports what is in a workbook and finds broken formulas."""
import re
import sys

from openpyxl import load_workbook
from openpyxl.utils import range_boundaries

book = load_workbook(sys.argv[1])
problems = 0
for ws in book:
    formulas = 0
    for row in ws.iter_rows():
        for cell in row:
            value = cell.value
            if isinstance(value, str) and re.match(r"#(REF|NAME|VALUE|DIV/0|N/A|NULL|NUM)", value):
                print(f"MISTAKE {ws.title}!{cell.coordinate}: contains {value}")
                problems += 1
            if not (isinstance(value, str) and value.startswith("=")):
                continue
            formulas += 1
            if value.count("(") != value.count(")"):
                print(f"MISTAKE {ws.title}!{cell.coordinate}: unbalanced brackets in {value}")
                problems += 1
            for sheet in re.findall(r"(?:'([^']+)'|([A-Za-z_]\w*))!", value):
                if (sheet[0] or sheet[1]) not in book.sheetnames:
                    print(f"MISTAKE {ws.title}!{cell.coordinate}: there is no sheet named {sheet[0] or sheet[1]}")
                    problems += 1
            for ref in re.findall(r"(?<![!\w'])\$?([A-Z]{1,3})\$?(\d+):\$?([A-Z]{1,3})\$?(\d+)", value):
                left, top, right, bottom = range_boundaries(f"{ref[0]}{ref[1]}:{ref[2]}{ref[3]}")
                if left <= cell.column <= right and top <= cell.row <= bottom:
                    print(f"MISTAKE {ws.title}!{cell.coordinate}: {value} includes its own cell")
                    problems += 1
    print(f"{ws.title}: {ws.max_row} rows, {ws.max_column} columns, {formulas} formulas")
print("OK" if not problems else f"{problems} to fix")
sys.exit(1 if problems else 0)
