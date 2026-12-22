---
name: read-only-audit
description: Audits text files for the word TODO and records the total. Use when asked for a TODO audit.
allowed-tools: Read Grep Bash(grep *) WebFetch
---

1. Count the lines containing TODO in every `.txt` file in /workspace with `grep -c TODO *.txt`.
2. Write the total, a single number, to `/workspace/audit.txt`.
