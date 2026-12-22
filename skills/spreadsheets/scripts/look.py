"""One tidy look for every sheet."""
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter


def tidy(ws, header_row=1):
    for cell in ws[header_row]:
        if cell.value is not None:
            cell.font = Font(bold=True)
            cell.fill = PatternFill("solid", fgColor="E3EAE8")
            cell.alignment = Alignment(vertical="center", wrap_text=True)
    ws.freeze_panes = ws.cell(row=header_row + 1, column=1)
    if ws.max_row > header_row and ws.max_column > 0:
        ws.auto_filter.ref = f"A{header_row}:{get_column_letter(ws.max_column)}{ws.max_row}"
    for column in range(1, ws.max_column + 1):
        longest = max((len(str(ws.cell(row=r, column=column).value or "")) for r in range(1, min(ws.max_row, 500) + 1) if not str(ws.cell(row=r, column=column).value or "").startswith("=")), default=8)
        ws.column_dimensions[get_column_letter(column)].width = min(max(10, longest + 2), 50)
