"""Draws one chart from a table as a picture of 1600 by 1000 points."""
import argparse
import math
import os
import sys
import warnings

try:
    import matplotlib
    # Without a screen, whatever the machine is set to.
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    import pandas as pd
except ImportError as missing:
    sys.exit(f"{missing.name} is not installed here, so this script cannot run. Tell the user, and follow \"If the scripts cannot run\" in the skill.")

from profile import Unreadable, counted, read, shown

INK, QUIET, GRID = "#191919", "#666666", "#e4e4e4"
# In this order neighbours stay apart for people who see colours differently. The shapes help where dots mix.
COLOURS = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"]
SHAPES = ["o", "s", "^", "D", "v", "P", "X", "*"]
MOST_BARS = 60
NO_VALUE = "(empty)"


def is_number(column):
    return pd.api.types.is_numeric_dtype(column) and not pd.api.types.is_bool_dtype(column)


def is_date(column):
    return pd.api.types.is_datetime64_any_dtype(column)


def need_number(table, name):
    if not is_number(table[name]):
        raise Unreadable(f'The column "{name}" holds {"dates" if is_date(table[name]) else "text"}, not numbers.')


def amount(value, _position=None):
    # A thin space between thousands is read the same in every language.
    return f"{value:,.10g}".replace(",", "\u2009").replace("-", "\u2212")


def called(group):
    # The space keeps a name that begins with "_", which would be left out of the legend.
    return f" {group}"


def prepare(table, args):
    """Only the rows and columns that are drawn, and the names of the groups in the order of the file."""
    wanted = [args.x, *([args.y] if args.y else []), *([args.group] if args.group else [])]
    for name in wanted:
        if name not in table.columns:
            raise Unreadable(f'There is no column "{name}". Columns: {", ".join(table.columns)}.')
        if list(table.columns).count(name) > 1:
            raise Unreadable(f'There are several columns "{name}". Give each a name of its own first.')
    if args.y:
        need_number(table, args.y)
    if args.kind == "histogram":
        need_number(table, args.x)
    if args.kind == "scatter" and not is_date(table[args.x]):
        need_number(table, args.x)
    needed = [name for name in (args.x, args.y) if name]
    data = pd.DataFrame({"x": table[args.x], "y": table[args.y] if args.y else 0})
    data["group"] = table[args.group].map(lambda value: shown(value) or NO_VALUE) if args.group else ""
    full = data.replace([math.inf, -math.inf], float("nan")).dropna(subset=["x", "y"])
    notes = []
    if len(full) < len(data):
        notes.append(f"{counted(len(data) - len(full), 'row')} without a value in {' or '.join(needed)} left out.")
    if full.empty:
        raise Unreadable("There is no row to draw.")
    groups = list(dict.fromkeys(full["group"]))
    if len(groups) > len(COLOURS):
        raise Unreadable(f'The column "{args.group}" has {len(groups)} different values, and {len(COLOURS)} can be told apart. Put the small ones together first.')
    return full, groups, notes


def by_x(data, groups, args, notes):
    """One row for each x and one column for each group."""
    if data.duplicated(["x", "group"]).any():
        notes.append(f"Rows with the same {args.x} were added up. For an average, calculate it first and draw that.")
        args.y_label = f"{args.y} (sum)"
    ordered = is_number(data["x"]) or is_date(data["x"])
    if not ordered:
        data = data.assign(x=data["x"].map(shown))
    order = sorted(data["x"].unique()) if ordered else list(dict.fromkeys(data["x"]))
    return data.groupby(["x", "group"])["y"].sum().unstack().reindex(index=order, columns=groups)


def name_places(axes, names):
    """Names below the marks: slanted when they are long, and only some of them when they are many."""
    step = math.ceil(len(names) / 30)
    drawn = names[::step]
    # About 80 letters fit side by side, and each name has only its own share of them.
    slanted = (max(map(len, drawn)) + 1) * len(drawn) > 80
    axes.set_xticks(range(0, len(names), step), drawn, rotation=40 if slanted else 0, ha="right" if slanted else "center", rotation_mode="anchor" if slanted else "default")


def draw_line(axes, data, groups, args, notes):
    table = by_x(data, groups, args, notes)
    ordered = is_number(data["x"]) or is_date(data["x"])
    for colour, group in zip(COLOURS, groups):
        values = table[group]
        places = pd.Series(values.index if ordered else range(len(values)), index=values.index)[values.notna()]
        few = len(places) <= 40
        axes.plot(places.to_numpy(), values.dropna().to_numpy(), color=colour, linewidth=2, solid_capstyle="round", solid_joinstyle="round",
                  marker="o" if few else None, markersize=6, markeredgecolor="white", label=called(group))
    if not ordered:
        name_places(axes, list(table.index))
    return f"{counted(len(table), 'place')} along {args.x}"


def draw_bar(axes, data, groups, args, notes):
    table = by_x(data, groups, args, notes)
    if len(table) > MOST_BARS:
        raise Unreadable(f'The column "{args.x}" has {len(table)} different values, too many for bars. Keep the largest {MOST_BARS // 3} first, or draw a line.')
    width = 0.8 / len(groups)
    for index, (colour, group) in enumerate(zip(COLOURS, groups)):
        places = [place - 0.4 + width * (index + 0.5) for place in range(len(table))]
        bars = axes.bar(places, table[group].to_numpy(), width=min(width, 0.6), color=colour, edgecolor="white", linewidth=1, label=called(group))
        if len(groups) == 1 and len(table) <= 12:
            axes.bar_label(bars, fmt=lambda value: amount(float(f"{value:.6g}")), padding=3, fontsize=10, color=INK)
    if (table.min() < 0).any():
        axes.axhline(0, color=QUIET, linewidth=1)
    # One or two bars do not fill the whole picture.
    middle, half = (len(table) - 1) / 2, max(len(table), 4) / 2
    axes.set_xlim(middle - half, middle + half)
    name_places(axes, [shown(value) for value in table.index])
    return counted(int(table.notna().sum().sum()), "bar")


def draw_scatter(axes, data, groups, args, notes):
    size = 50 if len(data) <= 500 else 14
    for colour, shape, group in zip(COLOURS, SHAPES, groups):
        part = data[data["group"] == group]
        axes.scatter(part["x"].to_numpy(), part["y"].to_numpy(), s=size, color=colour, marker=shape, alpha=0.8, edgecolors="white", linewidths=0.6, label=called(group))
    return counted(len(data), "point")


def draw_histogram(axes, data, groups, args, notes):
    number = min(max(math.ceil(math.sqrt(len(data))), 5), 40)
    # Side by side, so that no group hides another.
    axes.hist([data[data["group"] == group]["x"].to_numpy(dtype=float) for group in groups], bins=number, color=COLOURS[: len(groups)], edgecolor="white", linewidth=1, label=[called(group) for group in groups])
    axes.yaxis.get_major_locator().set_params(integer=True)
    return f"{counted(len(data), 'value')} in {number} steps"


def draw(table, args):
    data, groups, notes = prepare(table, args)
    args.y_label = args.y or "Number of rows"
    # A name with two dollar signs is not a formula.
    plt.rcParams.update({"text.parse_math": False, "font.size": 11, "text.color": INK, "axes.labelcolor": QUIET, "xtick.color": QUIET, "ytick.color": QUIET})
    figure, axes = plt.subplots(figsize=(8, 5), dpi=200, layout="constrained")
    for side in ("top", "right", "left"):
        axes.spines[side].set_visible(False)
    axes.spines["bottom"].set_color(GRID)
    axes.tick_params(length=0)
    axes.grid(axis="both" if args.kind == "scatter" else "y", color=GRID, linewidth=0.8)
    axes.set_axisbelow(True)
    if args.kind in ("line", "scatter", "histogram") and is_number(data["x"]):
        # Years are not amounts: no space between their thousands.
        axes.ticklabel_format(axis="x", style="plain", useOffset=False)
        if args.kind != "histogram" and (data["x"] % 1 == 0).all():
            axes.xaxis.get_major_locator().set_params(integer=True)
    drawn = {"line": draw_line, "bar": draw_bar, "scatter": draw_scatter, "histogram": draw_histogram}[args.kind](axes, data, groups, args, notes)
    axes.yaxis.set_major_formatter(amount)
    axes.set_xlabel(args.x)
    axes.set_ylabel(args.y_label)
    axes.set_title(args.title, loc="left", fontsize=15, fontweight="bold", pad=14, wrap=True)
    if args.group:
        figure.legend(title=args.group, loc="outside right upper", frameon=False, alignment="left")
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        figure.savefig(args.out, format="png")
    if any("missing from" in str(warning.message) for warning in caught):
        notes.append("Some letters are not in the font and show as boxes. Use other names for them.")
    return drawn, notes


def main():
    parser = argparse.ArgumentParser(description="Draws one chart from a .csv, .tsv or .xlsx file.")
    parser.add_argument("file")
    parser.add_argument("--kind", required=True, choices=["line", "bar", "scatter", "histogram"])
    parser.add_argument("--x", required=True)
    parser.add_argument("--y")
    parser.add_argument("--group")
    parser.add_argument("--sheet")
    parser.add_argument("--title", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    notes = []
    if args.kind == "histogram" and args.y:
        args.y = None
        notes.append("--y is not used for a histogram, which counts rows.")
    if args.kind != "histogram" and not args.y:
        raise Unreadable(f"--y is needed for a {args.kind} chart.")
    if not args.out.lower().endswith(".png"):
        raise Unreadable("--out must end in .png.")
    if not os.path.isdir(os.path.dirname(args.out) or "."):
        raise Unreadable(f"There is no folder {os.path.dirname(args.out)}.")
    tables = read(args.file, args.sheet)
    name, table = next(iter(tables.items()))
    if len(tables) > 1:
        notes.append(f'Drawn from the first sheet, "{name}". Choose another with --sheet.')
    drawn, more = draw(table, args)
    print("\n".join([f"{args.out}: {args.kind} chart, {drawn}.", *notes, *more]))


if __name__ == "__main__":
    try:
        main()
    except Unreadable as problem:
        sys.stderr.write(f"{problem}\n")
        sys.exit(2)
