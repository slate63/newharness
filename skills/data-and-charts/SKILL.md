---
name: data-and-charts
description: Looks at tables (.csv, .xlsx), calculates with them and draws charts as pictures. Use when the user gives you data to analyse, compare or plot.
license: Apache-2.0
---

# Data and charts

Two scripts look at a table and draw it. They need Python with `pandas` and `matplotlib`, which not every server has. Save results in /workspace.

## Steps

1. Look first: `python3 /skills/data-and-charts/scripts/profile.py <file>`. It prints the sheets, columns, gaps, smallest and largest values and five rows. If it cannot run, go to "If the scripts cannot run".
2. Calculate with pandas in one script saved in /workspace. Print every result you want to name, and never work one out in your head:

```python
import sys; sys.path.insert(0, "/skills/data-and-charts/scripts")
from profile import read  # knows the separator, decimal commas and dates
table = next(iter(read("/workspace/sales.csv").values()))  # or read(file)["Sheet name"]
result = table.groupby("Region", as_index=False)["Sales"].sum()
print(result.to_string())
result.to_csv("/workspace/by-region.csv", index=False)
```

3. Draw with `chart.py`, from the file itself or from the result you saved:

```
python3 /skills/data-and-charts/scripts/chart.py /workspace/by-region.csv --kind bar --x Region --y Sales --title "The north sells most" --out /workspace/by-region.png
```

4. In the reply, say what the numbers show, mention gaps or rows left out, and name the files you made.

## Choosing the chart

| To show | `--kind` |
|---|---|
| Change over time | `line` |
| Amounts side by side | `bar` |
| Whether two numbers go together | `scatter` |
| How values spread | `histogram`, without `--y` |

- `--group <column>` gives each value of that column its own colour, at most 8.
- `--sheet <name>` chooses a sheet of an `.xlsx`; otherwise the first is drawn.
- Column names must be written exactly as `profile.py` prints them.
- Lines and bars add up rows with the same `--x`. For an average, calculate it first.

If a column of formulas in an `.xlsx` is empty, the file was never opened in a spreadsheet program, so it holds no results. Calculate them yourself.

## If the scripts cannot run

This is so when you have no tool `run`, when it answers that commands cannot run on this server, or when a script says that `pandas` or `matplotlib` is not installed. Do not try to get round it, and never pretend that something was calculated or drawn.

1. Tell the user which it is: this server cannot run commands, or it lacks the packages. The administrator can change that.
2. Read the file with `read`, and answer what can be seen in it directly. Do not give sums or averages that nothing calculated.
3. For a small table, offer a chart beside the chat instead: a `panel` item of type `html` that holds the values and draws them with `/panel-lib/chart.js`. Let its script do any calculation. It is a page, not a picture file.
