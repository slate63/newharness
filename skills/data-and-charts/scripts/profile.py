"""Says what is in a table: sheets, columns, gaps, smallest and largest values, and the first rows."""
import csv
import os
import re
import sys

try:
    import pandas as pd
except ImportError:
    sys.exit("pandas is not installed here, so this script cannot run. Tell the user, and follow \"If the scripts cannot run\" in the skill.")

LIMIT = 2000
LARGE = 50 * 1000 * 1000
PLAIN = r"[+-]?\d+(\.\d+)?([eE][+-]?\d+)?"
POINT = r"[+-]?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?"
COMMA = r"[+-]?(\d{1,3}(\.\d{3})+|\d+)(,\d+)?"


class Unreadable(Exception):
    """Something to tell the reader in one sentence."""


def separator(path, encoding):
    """The one that cuts the first lines into as many pieces as the header has."""
    with open(path, encoding=encoding, errors="replace", newline="") as file:
        lines = file.read(200_000).splitlines(keepends=True)
    if len(lines) > 200:
        lines = lines[:200]
    best, best_share = None, 0.0
    # A comma comes last, because it also stands inside numbers.
    for mark in (";", "\t", "|", ","):
        widths = [len(row) for row in csv.reader(lines, delimiter=mark) if row]
        if not widths or widths[0] < 2:
            continue
        share = sum(width == widths[0] for width in widths) / len(widths)
        if share > best_share:
            best, best_share = mark, share
    # A single column: a mark that does not occur, so that decimal commas stay whole.
    return best or "\t"


def typed(column, comma):
    """Text that is all numbers or all dates becomes that. Codes such as 01234 stay text."""
    if not (pd.api.types.is_object_dtype(column) or pd.api.types.is_string_dtype(column)):
        return column
    values = column.dropna()
    if values.empty or not all(isinstance(value, str) for value in values):
        return column
    values = values.str.strip()
    if values.str.fullmatch(r"\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?").all():
        style = "ISO8601"
    elif values.str.fullmatch(r"\d{1,2}\.\d{1,2}\.\d{4}").all():
        style = "%d.%m.%Y"
    else:
        style = None
    if style:
        try:
            return pd.to_datetime(column.str.strip(), format=style)
        except ValueError:
            return column
    if values.str.fullmatch(r"[+-]?0\d+").any() or values.str.fullmatch(r"\d{16,}").any():
        return column
    as_comma = values.str.fullmatch(COMMA).all()
    as_point = values.str.fullmatch(POINT).all()
    if as_comma and (comma or not (as_point or values.str.fullmatch(PLAIN).all())):
        text = column.str.strip().str.replace(".", "", regex=False).str.replace(",", ".", regex=False)
    elif as_point:
        text = column.str.strip().str.replace(",", "", regex=False)
    elif values.str.fullmatch(PLAIN).all():
        text = column.str.strip()
    else:
        return column
    return pd.to_numeric(text)


def tidy(table, comma):
    names = [str(name).strip() for name in table.columns]
    if len(set(names)) == len(names):
        table.columns = names
    else:
        table.columns = [str(name) for name in table.columns]
    if comma is None:
        # One number such as 1.234,50 settles how 1.234 is meant in the other columns.
        sure = r"\s*[+-]?(\d{1,3}(\.\d{3})+,\d+|\d+,(\d{1,2}|\d{4,}))\s*"
        comma = any(table[name].str.fullmatch(sure).any() for name in table.columns)
    for name in table.columns:
        table[name] = typed(table[name], comma)
    return table


def read(path, sheet=None, rows=None):
    """All sheets of a .csv, .tsv or .xlsx as {name: table}, or only the sheet that is named."""
    kind = os.path.splitext(path)[1].lower()
    if kind not in (".csv", ".tsv", ".xlsx"):
        raise Unreadable(f"This reads .csv, .tsv and .xlsx, not {kind or 'a file without an ending'}.")
    if not os.path.isfile(path):
        raise Unreadable(f"There is no file {path}.")
    try:
        if kind == ".xlsx":
            tables = pd.read_excel(path, sheet_name=None, nrows=rows)
            tables = {str(name): tidy(table, False) for name, table in tables.items()}
        else:
            name = os.path.splitext(os.path.basename(path))[0]
            tables = {name: read_text(path, kind, rows)}
    except pd.errors.EmptyDataError:
        raise Unreadable("This file is empty.") from None
    except Unreadable:
        raise
    except Exception as error:
        raise Unreadable(f"This file could not be read as a table: {str(error).strip().splitlines()[0] if str(error).strip() else type(error).__name__}") from None
    if sheet is None:
        return tables
    if sheet not in tables:
        raise Unreadable(f'There is no sheet "{sheet}". Sheets: {", ".join(tables)}.')
    return {sheet: tables[sheet]}


def read_text(path, kind, rows):
    with open(path, "rb") as file:
        start = file.read(2)
    encodings = ["utf-16"] if start in (b"\xff\xfe", b"\xfe\xff") else ["utf-8-sig", "cp1252"]
    for encoding in encodings:
        mark = "\t" if kind == ".tsv" else separator(path, encoding)
        try:
            table = pd.read_csv(path, sep=mark, encoding=encoding, dtype=str, nrows=rows, index_col=False,
                                encoding_errors="replace" if encoding == "cp1252" else "strict")
        except UnicodeDecodeError:
            continue
        return tidy(table, True if mark == ";" and not has_points(table) else None)
    raise Unreadable("The letters of this file are in an encoding this script does not know. Save it as UTF-8.")


def has_points(table):
    """Whether a number such as 3.5 shows that the point is the decimal mark."""
    sure = r"\s*[+-]?(\d+\.(\d{1,2}|\d{4,})|\d{1,3}(,\d{3})+\.\d+)\s*"
    return any(table[name].str.fullmatch(sure).any() for name in table.columns)


def shown(value, most=40):
    if pd.api.types.is_scalar(value) and pd.isna(value):
        return ""
    if isinstance(value, pd.Timestamp):
        return str(value.date()) if value == value.normalize() else str(value)
    if isinstance(value, float):
        return format(value, ".15g")
    text = " ".join(str(value).split())
    return text if len(text) <= most else text[: most - 1] + "…"


def counted(number, word):
    return f"{number:,} {word}{'' if number == 1 else 's'}"


def about(name, column):
    gaps = f", {counted(int(column.isna().sum()), 'gap')}"
    values = column.dropna()
    label = shown(name, 80)
    if values.empty:
        return f"- {label}: empty{gaps}"
    if pd.api.types.is_bool_dtype(column):
        return f"- {label}: yes or no{gaps}, {int(values.sum()):,} yes"
    if pd.api.types.is_numeric_dtype(column) or pd.api.types.is_datetime64_any_dtype(column):
        kind = "number" if pd.api.types.is_numeric_dtype(column) else "date"
        return f"- {label}: {kind}{gaps}, {shown(values.min())} to {shown(values.max())}"
    texts = values.map(str)
    kind = "text" if all(isinstance(value, str) for value in values) else "mixed"
    return f'- {label}: {kind}{gaps}, {texts.nunique():,} different, "{shown(texts.min(), 24)}" to "{shown(texts.max(), 24)}"'


def first_rows(table, room):
    """Five rows, with as many columns as there is room for."""
    head = table.head(5)
    lines = ["|"] * (len(head) + 1)
    used = 0
    for position in range(len(table.columns)):
        cells = [shown(table.columns[position], 30), *(shown(value, 30) for value in head.iloc[:, position])]
        longer = [f"{line} {cell} |" for line, cell in zip(lines, cells)]
        if sum(map(len, longer)) + len(longer) + 60 > room:
            break
        lines, used = longer, position + 1
    if not used or not len(head):
        return []
    left = len(table.columns) - used
    return [f"First {counted(len(head), 'row')}{f', without the last {left:,} of the columns' if left else ''}:", *lines]


def describe(name, table, room):
    title = f'## {shown(name)}: {counted(len(table), "row")}, {counted(len(table.columns), "column")}'
    lines = [title]
    # The columns matter most; the rows get what is left, and at least a third.
    space = room - len(title) - 1
    columns = [about(column, table.iloc[:, position]) for position, column in enumerate(table.columns)]
    kept, used = 0, 0
    for line in columns:
        if used + len(line) + 1 + 30 > space * 2 // 3:
            break
        used += len(line) + 1
        kept += 1
    lines += columns[:kept]
    if kept < len(columns):
        lines.append(f"- … and {counted(len(columns) - kept, 'more column')}")
    rest = room - sum(len(line) + 1 for line in lines)
    return "\n".join(lines + first_rows(table, rest))


def profile(path, large):
    lines = []
    if large:
        lines += ["This is large for the built-in shell. Read it in parts.", "Only the first 100,000 rows were read."]
    tables = read(path, rows=100_000 if large else None)
    room = LIMIT - sum(len(line) + 1 for line in lines)
    left = len(tables)
    for name, table in tables.items():
        share = (room - 30) // left
        # With many sheets, a few that can be read say more than a line of each.
        text = describe(name, table, max(share, 400))
        if len(text) + 1 > room - 30:
            break
        lines.append(text)
        room -= len(text) + 1
        left -= 1
    if left:
        lines.append(f"… and {counted(left, 'more sheet')}")
    return "\n".join(lines)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.stderr.write("Usage: profile.py <file.csv, .tsv or .xlsx>\n")
        sys.exit(2)
    try:
        # Only the built-in shell is Python as WebAssembly; its memory is small.
        large = sys.platform == "emscripten" and os.path.isfile(sys.argv[1]) and os.path.getsize(sys.argv[1]) > LARGE
        print(profile(sys.argv[1], large))
    except Unreadable as problem:
        sys.stderr.write(f"{problem}\n")
        sys.exit(2)
