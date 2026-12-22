# Example: compare three ways to heat a workshop

The user wants a two-page comparison, from the documents in /workspace/sources. Every note gets the same headings, agreed beforehand, so all three can be written at once and joined without rework.

| Task | Helper | Needs | Files |
|---|---|---|---|
| heat-pump | builder | nothing | notes/heat-pump.md |
| gas | builder | nothing | notes/gas.md |
| wood | builder | nothing | notes/wood.md |
| report | joiner | heat-pump, gas, wood | report.md |
| review | reviewer | report | none |

The three notes start at once. When you read of a mistake in one note, the report is already built on it. Send a new list of three: that note, `report` with only that note in `needs`, and `review`. The other notes stay as they are.

```json
{"tasks": [
  {"id": "heat-pump", "helper": "builder", "task": "Read /workspace/sources and write /workspace/notes/heat-pump.md about heating a 60 m2 workshop with a heat pump. Use the headings Cost to buy, Cost per year, Upkeep, Limits. Name the source file after each fact and write \"not found\" where there is none. Report the gaps.", "files": ["notes/heat-pump.md"], "check": "four headings, and a source after each fact"},
  {"id": "gas", "helper": "builder", "task": "Read /workspace/sources and write /workspace/notes/gas.md about heating a 60 m2 workshop with gas. Use the headings Cost to buy, Cost per year, Upkeep, Limits. Name the source file after each fact and write \"not found\" where there is none. Report the gaps.", "files": ["notes/gas.md"], "check": "four headings, and a source after each fact"},
  {"id": "wood", "helper": "builder", "task": "Read /workspace/sources and write /workspace/notes/wood.md about heating a 60 m2 workshop with a wood stove. Use the headings Cost to buy, Cost per year, Upkeep, Limits. Name the source file after each fact and write \"not found\" where there is none. Report the gaps.", "files": ["notes/wood.md"], "check": "four headings, and a source after each fact"},
  {"id": "report", "helper": "joiner", "task": "From heat-pump.md, gas.md and wood.md in /workspace/notes, write /workspace/report.md: one table with the headings Cost to buy, Cost per year, Upkeep, Limits, then a recommendation in one paragraph. At most two pages. Add no facts of your own. Report what is still not found.", "needs": ["heat-pump", "gas", "wood"], "files": ["report.md"], "check": "every number is also in a note"},
  {"id": "review", "helper": "reviewer", "task": "Compare /workspace/report.md with the notes in /workspace/notes and the documents in /workspace/sources. List each claim that no source supports and each number that differs. Change nothing.", "needs": ["report"], "check": "every number in the table was compared"}
]}
```
