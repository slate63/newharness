#!/bin/bash
# Runs every bundled skill's scripts once, offline, in the image. Usage: docker run --rm --network none -i --entrypoint bash newharness-server -s < this file
set -euo pipefail
mkdir /tmp/w && cd /tmp/w && S=/app/skills
printf '# Title é\n\nHello **bold** and *it*.\n\n- a\n- b\n\n1. x\n2. y\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n---\n\n## More\n\nText <b>&\n' > d.md
python3 $S/word-documents/scripts/from_markdown.py d.md d.docx && python3 $S/word-documents/scripts/show.py d.docx | grep -q "| 1 | 2 |"
python3 $S/pdf-files/scripts/from_markdown.py d.md d.pdf && python3 $S/pdf-files/scripts/pages.py text d.pdf | grep -q "Title é"
P=$S/pdf-files/scripts/pages.py; python3 $P merge m.pdf d.pdf d.pdf; python3 $P take m.pdf 2,1 t.pdf; python3 $P rotate m.pdf 1 90 r.pdf; python3 $P info r.pdf | grep -q "4 pages"
python3 - <<'PY'
import sys; sys.path.insert(0, "/app/skills/spreadsheets/scripts")
import openpyxl; from look import tidy
b = openpyxl.Workbook(); w = b.active
for r in (["Item", "Cost"], ["a", 1], ["b", 2], ["Total", "=SUM(B2:B3)"]): w.append(r)
tidy(w); b.save("s.xlsx"); w["B4"] = "=SUM(B2:B4)"; b.save("bad.xlsx")
PY
python3 $S/spreadsheets/scripts/check.py s.xlsx | grep -q OK; ! python3 $S/spreadsheets/scripts/check.py bad.xlsx; python3 $S/spreadsheets/scripts/show.py s.xlsx --formulas | grep -q SUM
echo '{"title":"T","slides":[{"title":"P","bullets":["a"],"notes":"n"},{"title":"C","chart":{"type":"pie","categories":["x"],"series":{"s":[1]}}},{"title":"T","table":[["a"],["b"]]},{"section":"S"},{"title":"2","left":["l"],"right":["r"]}]}' > k.json
python3 $S/presentations/scripts/build.py k.json k.pptx && python3 $S/presentations/scripts/show.py k.pptx | grep -q "Notes: n"
python3 $S/write-a-skill/scripts/check.py $S/plan-in-parallel
mkdir -p my-skill && printf -- '---\nname: my-skill\ndescription: Does a thing. Use when asked.\n---\n\nDo the thing step by step.\n' > my-skill/SKILL.md && python3 $S/write-a-skill/scripts/check.py my-skill
echo "all bundled skill scripts ran offline"
