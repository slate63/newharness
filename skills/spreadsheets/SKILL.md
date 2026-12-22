---
name: spreadsheets
description: Creates, reads and edits Excel workbooks (.xlsx) and CSV files, with formulas and formatting. Use when the user wants a spreadsheet, budget, tracker or table as a file, or gives you an .xlsx or .csv.
license: Apache-2.0
---

# Spreadsheets

Use Python with `openpyxl`, which is installed. Save the result in /workspace and tell the user its name.

## Create

1. Write a script in /workspace that builds the workbook with `openpyxl.Workbook()`.
2. Use formulas for anything calculated, for example `ws["D2"] = "=B2*C2"` and `ws["D10"] = "=SUM(D2:D9)"`. Never type in a total you worked out yourself.
3. Finish with the shared look:

```python
import sys; sys.path.insert(0, "/skills/spreadsheets/scripts")
from look import tidy
tidy(ws)  # bold header row, frozen panes, column widths, filter
```

4. Set number formats where they help: `cell.number_format = "#,##0.00"`, `"0%"`, `"yyyy-mm-dd"`.
5. Run `python3 /skills/spreadsheets/scripts/check.py /workspace/<name>.xlsx`. It lists sheets, formulas and mistakes. Fix every mistake.

Formulas have no saved result until the file is opened in a spreadsheet program. If the user needs the numbers now, work them out in Python and say them in your reply.

## Read

`python3 /skills/spreadsheets/scripts/show.py <file.xlsx or file.csv> [rows]` prints each sheet. Add `--formulas` to see formulas.

## Edit

Open with `openpyxl.load_workbook(path)`, change only the cells needed, and save under a new name unless the user asked to replace the file.
