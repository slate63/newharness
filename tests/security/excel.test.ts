import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { workbook } from "../../packages/core/src/items/export/workbook.ts";

const folder = mkdtempSync(join(tmpdir(), "nh-excel-"));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

/** Reads a file with openpyxl, which the image has for the assistant's own scripts, so that not only our own reader understands it. */
const script = `
import json, sys
from openpyxl import load_workbook
formulas, values = load_workbook(sys.argv[1]), load_workbook(sys.argv[1], data_only=True)
def cells(book): return {s.title: [[str(c.value) if c.is_date else c.value for c in row] for row in s.iter_rows()] for s in book}
first = formulas.worksheets[0]
print(json.dumps({
  "formulas": cells(formulas), "values": cells(values), "links": len(formulas._external_links), "kinds": [c.data_type for c in first[3]],
  "lists": [[str(v.sqref), v.type, v.formula1] for v in first.data_validations.dataValidation], "frozen": first.freeze_panes, "bold": first["A1"].font.b, "format": first["C2"].number_format,
}))
`;

it("an exported Excel file is read by another program as it was meant, and no text in it is a formula", async () => {
  const content = '# Trip\nItem,Paid [number],Due [date],Done [yes/no],State [open|paid]\nHotel & "bar",3,2026-12-22,yes,open\n"=cmd|\'/c calc\'!A1",6,,no,paid\nAll,=SUM(B2:B3),=MAX(C2:C3),=D2="yes","=CONCAT(E2,"" "",E3)"\n# a/b\nX\n1\n# a:b\nY\n2\n';
  const { bytes } = await workbook({ type: "sheet", title: "Trip", language: "", content, format: "xlsx", paper: "a4", pictures: [], today: "2026-12-22" });
  const file = join(folder, "trip.xlsx");
  writeFileSync(file, bytes);
  const day = "2026-12-22 00:00:00", command = "=cmd|'/c calc'!A1";
  expect(JSON.parse(execFileSync("python3", ["-c", script, file], { encoding: "utf8" }))).toEqual({
    formulas: { Trip: [["Item", "Paid", "Due", "Done", "State"], ['Hotel & "bar"', 3, day, true, "open"], [command, 6, null, false, "paid"], ["All", "=SUM(B2:B3)", "=MAX(C2:C3)", "=D2=TRUE", '=_xlfn.CONCAT(E2," ",E3)']], "a b": [["X"], ["1"]], "a b (2)": [["Y"], ["2"]] },
    values: { Trip: [["Item", "Paid", "Due", "Done", "State"], ['Hotel & "bar"', 3, day, true, "open"], [command, 6, null, false, "paid"], ["All", 9, day, true, "open paid"]], "a b": [["X"], ["1"]], "a b (2)": [["Y"], ["2"]] },
    links: 0, kinds: ["s", "n", "n", "b", "s"], lists: [["E2:E1048576", "list", '"open,paid"']], frozen: "A2", bold: true, format: "yyyy\\-mm\\-dd",
  });
});
