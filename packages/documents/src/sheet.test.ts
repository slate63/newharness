import { describe, expect, it } from "vitest";
import { applyChanges } from "./changes.ts";
import { changeCell, evaluate, insertColumn, insertRow, parseSheet, removeColumn, removeRow, type Sheet } from "./sheet.ts";

const rowsOf = (text: string, sheet = 0): string[][] | undefined => parseSheet(text).sheets[sheet]?.rows;
const set = (text: string, row: number, column: number, value: string, sheet = 0): string => applyChanges(text, [changeCell(text, { sheet, row, column }, value)]);

describe("reading a sheet", () => {
  it("reads cells, also with commas, quotes and lines in them", () => {
    const text = 'Name,Note\nAda,"a,""b"""\nBob,"two\n\n# lines"\n';
    expect(parseSheet(text)).toEqual({
      sheets: [{ name: "Sheet 1", columns: [{ name: "Name", kind: "text", choices: [] }, { name: "Note", kind: "text", choices: [] }], rows: [["Ada", 'a,"b"'], ["Bob", "two\n\n# lines"]], from: 0, to: text.length - 1 }],
      problems: [],
    });
    expect(rowsOf("\uFEFFA,B\r\n1,2\r\n\r\n3,\r\n")).toEqual([["1", "2"], ["3", ""]]);
    expect(rowsOf('A,B\n"x"y,a"b')).toEqual([["xy", 'a"b']]);
  });
  it("reads several sheets", () => {
    const text = "# Costs\nA\n1\n\n# Plan, later\n# Trips\nB,C\n2,3", { sheets, problems } = parseSheet(text);
    expect(sheets.map(({ name, rows }) => ({ name, rows }))).toEqual([{ name: "Costs", rows: [["1"], ["# Plan"]] }, { name: "Trips", rows: [["2", "3"]] }]);
    expect(sheets.map(({ from, to }) => text.slice(from, to))).toEqual(["# Costs\nA\n1\n\n# Plan, later", "# Trips\nB,C\n2,3"]);
    expect(problems).toEqual(['Sheet "Costs": Row 3 has 2 cells, the header has 1. Put text with a comma in double quotes.']);
  });
  it("reads the kinds of columns", () => {
    const columns = parseSheet("Paid [number],Due [Date], Done [yes/no] ,State [open| done|open],Weight [kg],[number],Plain [text]").sheets[0]?.columns;
    expect(columns).toEqual([
      { name: "Paid", kind: "number", choices: [] }, { name: "Due", kind: "date", choices: [] }, { name: "Done", kind: "yes/no", choices: [] }, { name: "State", kind: "choice", choices: ["open", "done"] },
      { name: "Weight [kg]", kind: "text", choices: [] }, { name: "", kind: "number", choices: [] }, { name: "Plain", kind: "text", choices: [] },
    ]);
  });
  it("gives each value its kind, and leaves as text and counts what does not fit", () => {
    const { sheets, problems } = parseSheet("N [number],D [date],Y [yes/no],S [open|done]\n-1.5,2026-12-22,yes,open\n\"1,5\",2026-02-30,Yes,shut\n1e999,22.12.2026,,\n, , no,done\n=1/0,=1,=2,=3");
    expect(evaluate(sheets[0] as Sheet, { today: "2026-12-22" }).slice(0, 4)).toEqual([
      [{ kind: "number", number: -1.5 }, { kind: "date", date: "2026-12-22" }, { kind: "yes-no", yes: true }, { kind: "text", text: "open" }],
      [{ kind: "text", text: "1,5" }, { kind: "text", text: "2026-02-30" }, { kind: "text", text: "Yes" }, { kind: "text", text: "shut" }],
      [{ kind: "text", text: "1e999" }, { kind: "text", text: "22.12.2026" }, { kind: "yes-no", yes: false }, { kind: "empty" }],
      [{ kind: "empty" }, { kind: "empty" }, { kind: "yes-no", yes: false }, { kind: "text", text: "done" }],
    ]);
    expect(problems).toEqual([
      '2 values in "N" are not numbers such as 1234.5. The first is in row 3.',
      '2 values in "D" are not dates such as 2026-12-22. The first is in row 3.',
      '1 value in "Y" is not yes or no. It is in row 3.',
      '1 value in "S" is not one of the choices. It is in row 3.',
    ]);
  });
  it("says which rows do not fit the header, and fills up short ones", () => {
    const text = "A,B\n1,2,3\n4\n5,6\n1,2,3\n1,2,3\n1,2,3";
    expect(rowsOf(text)?.slice(0, 3)).toEqual([["1", "2"], ["4", ""], ["5", "6"]]);
    expect(parseSheet(text).problems).toEqual([
      "Row 2 has 3 cells, the header has 2. Put text with a comma in double quotes.",
      "Row 3 has 1 cell, the header has 2.",
      "Row 5 has 3 cells, the header has 2. Put text with a comma in double quotes.",
      "2 more rows do not have as many cells as the header.",
    ]);
    expect(parseSheet('A,B\n1,"2\n3,4').problems).toEqual(["Row 2 has a double quote that is not closed."]);
  });
  it("says when there is nothing to read", () => {
    expect(parseSheet(" \n")).toEqual({ sheets: [], problems: ["The sheet is empty."] });
    expect(parseSheet("# A\n# B\nC").problems).toEqual(['Sheet "A": There is no header.']);
  });
  it("reads as much as the limits allow", () => {
    const wide = Array.from({ length: 61 }, () => "x").join(","), long = `${wide}\n${"\n1".repeat(5001)}`;
    const many = parseSheet(Array.from({ length: 21 }, (_, at) => `# S${at}\nA`).join("\n")), one = parseSheet(long);
    expect(many.sheets).toHaveLength(20);
    expect(many.problems).toEqual(["Only the first 20 sheets are read."]);
    expect(one.sheets[0]?.rows).toHaveLength(5000);
    expect(one.sheets[0]?.columns).toHaveLength(60);
    expect(one.problems.slice(0, 2)).toEqual(["Only the first 60 columns are read.", "Only the first 5,000 rows are read."]);
    expect(parseSheet(`A\n=${"(".repeat(101)}1`).problems).toEqual(["Only formulas with up to 100 brackets inside each other are read. Row 2 has one with more."]);
    expect(parseSheet(`A\n=1${"+1".repeat(5000)}`).problems).toEqual(["Only formulas of up to 8,192 characters are read. Row 2 has a longer one."]);
  });
  it("reads two million characters made to keep it busy in a moment", () => {
    for (const part of [",", '"', '""', '",', "\n", '"\n', "a\n", "# \n", "[", " [", "|", "=(", "=A1,", "\r"]) {
      const text = `A [a${"|b".repeat(10)}],B\n${part.repeat(2_000_000 / part.length)}`, start = performance.now();
      for (const sheet of parseSheet(text).sheets) evaluate(sheet, { today: "2026-12-22" });
      parseSheet(part.repeat(2_000_000 / part.length));
      expect(performance.now() - start, JSON.stringify(part)).toBeLessThan(5000);
    }
  });
});

describe("changing a cell", () => {
  it("writes only that cell, in quotes where it needs them", () => {
    expect(changeCell("A,Done [yes/no]\nx,no\n", { sheet: 0, row: 0, column: 1 }, "yes")).toEqual([18, 20, "yes"]);
    expect(changeCell("A\nx", { sheet: 0, row: 0, column: 0 }, 'a,"b"')).toEqual([2, 3, '"a,""b"""']);
    expect(set("A,B,C\n1\n2,3,4", 0, 2, "x")).toBe("A,B,C\n1,,x\n2,3,4");
    expect(set("# S\nA\n1\n# T\nB\r\n2\r\n", 0, 0, "3", 1)).toBe("# S\nA\n1\n# T\nB\r\n3\r\n");
    expect(set('A,B\n"open', 0, 1, "x")).toBe('A,B\n"open",x');
  });
  it("keeps a line that would otherwise be read as nothing or as a new sheet", () => {
    for (const value of ["", " ", "# Total", "a\r", "\n"]) expect(rowsOf(set("A\n1\n2", 0, 0, value))).toEqual([[value], ["2"]]);
  });
  it("refuses a place that is not there", () => {
    for (const [sheet, row, column] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [0, 0, 0.5]] as const) expect(() => changeCell("A\n1", { sheet, row, column }, "x")).toThrow(RangeError);
  });
  it("gives the value back and leaves every other cell as it was, for 500 sheets", () => {
    let seed = 7;
    const next = (below: number): number => (seed = (seed * 48271) % 2147483647) % below;
    const pieces = ["a", ",", '"', "\n", "\r\n", "# ", " ", "=A1", "é", "😀", "1"];
    const value = (): string => Array.from({ length: next(5) }, () => pieces[next(pieces.length)]).join("");
    for (let round = 0; round < 500; round++) {
      const height = 1 + next(5), width = 1 + next(4), second = next(2);
      let text = `# One\n${Array.from({ length: width }, (_, at) => `C${at}`).join(",")}${`\n${width === 1 ? '""' : ",".repeat(width - 1)}`.repeat(height)}\n\n# Two\nX\ny\n`;
      if (second) text = text.replace("# One\n", "").replace("\n\n# Two\nX\ny\n", "");
      const cells = Array.from({ length: height }, () => Array.from({ length: width }, () => ""));
      for (let change = 0; change < 8; change++) {
        const row = next(height), column = next(width), written = value();
        text = set(text, row, column, written);
        (cells[row] as string[])[column] = written;
        expect(rowsOf(text)).toEqual(cells);
      }
      if (!second) expect(rowsOf(text, 1)).toEqual([["y"]]);
    }
  });
});

describe("adding and removing rows and columns", () => {
  const text = "Name,Paid [number]\nAda,3\nBob,4\nCy,5\nAll,=SUM(B2:B4)\nFirst,=B2\n";
  it("adds a row and moves the references", () => {
    expect(applyChanges(text, insertRow(text, { sheet: 0, row: 1 }))).toBe("Name,Paid [number]\nAda,3\n,\nBob,4\nCy,5\nAll,=SUM(B2:B5)\nFirst,=B2\n");
    expect(applyChanges(text, insertRow(text, { sheet: 0, row: 5 }))).toBe(`${text.trimEnd()}\n,\n`);
    expect(applyChanges("A", insertRow("A", { sheet: 0, row: 0 }))).toBe('A\n""');
    expect(applyChanges('A,B\n"x', insertRow('A,B\n"x', { sheet: 0, row: 1 }))).toBe('A,B\n"x"\n,');
    expect(rowsOf(applyChanges('A\n1\n"=A3', insertRow('A\n1\n"=A3', { sheet: 0, row: 2 })))).toEqual([["1"], ["=A3"], [""]]);
    expect(applyChanges('A,B\n1,"=A2', insertColumn('A,B\n1,"=A2', { sheet: 0, column: 0 }, "N"))).toBe('N,A,B\n,1,"=B2');
    expect(applyChanges('A,B\n1,"=B2', insertColumn('A,B\n1,"=B2', { sheet: 0, column: 1 }, "N"))).toBe('A,N,B\n1,,"=C2');
    expect(() => insertRow(text, { sheet: 0, row: 6 })).toThrow(RangeError);
  });
  it("removes a row and moves the references", () => {
    expect(applyChanges(text, removeRow(text, { sheet: 0, row: 0 }))).toBe("Name,Paid [number]\nBob,4\nCy,5\nAll,=SUM(B2:B3)\nFirst,=#REF!\n");
    expect(applyChanges("A\n1\n2", removeRow("A\n1\n2", { sheet: 0, row: 1 }))).toBe("A\n1");
    expect(() => removeRow(text, { sheet: 0, row: 5 })).toThrow(RangeError);
  });
  it("adds a column and moves the references", () => {
    expect(applyChanges(text, insertColumn(text, { sheet: 0, column: 1 }, "Due [date]"))).toBe("Name,Due [date],Paid [number]\nAda,,3\nBob,,4\nCy,,5\nAll,,=SUM(C2:C4)\nFirst,,=C2\n");
    expect(applyChanges("A,B\n1\n1,2", insertColumn("A,B\n1\n1,2", { sheet: 0, column: 2 }, "a,b"))).toBe('A,B,"a,b"\n1\n1,2,');
    expect(applyChanges("A\n=A2", insertColumn("A\n=A2", { sheet: 0, column: 0 }, "N"))).toBe("N,A\n,=B2");
    expect(() => insertColumn(text, { sheet: 0, column: 3 }, "x")).toThrow(RangeError);
  });
  it("removes a column and moves the references", () => {
    expect(applyChanges(text, removeColumn(text, { sheet: 0, column: 0 }))).toBe("Paid [number]\n3\n4\n5\n=SUM(A2:A4)\n=A2\n");
    expect(applyChanges("A,B\n1,=A2\r\n", removeColumn("A,B\n1,=A2\r\n", { sheet: 0, column: 0 }))).toBe("B\n=#REF!\r\n");
    expect(() => removeColumn("A\n1", { sheet: 0, column: 0 })).toThrow(RangeError);
  });
  it("keeps each row when only one column is left", () => {
    expect(removeColumn('A,B\n1,=LEN(A2&"")', { sheet: 0, column: 0 })).toEqual([[0, 2, ""], [4, 6, ""], [6, 17, '"=LEN(#REF!&"""")"']]);
    expect(removeColumn('A,B\n1,a"b', { sheet: 0, column: 0 })).toEqual([[0, 2, ""], [4, 6, ""]]);
    const before = "# x,B\n,1\n# y,2\nz\n,", after = applyChanges(before, removeColumn(before, { sheet: 0, column: 1 }));
    expect(parseSheet(after)).toMatchObject({ sheets: [{ columns: [{ name: "# x" }], rows: [[""], ["# y"], ["z"], [""]] }], problems: [] });
    expect(rowsOf(applyChanges(before, removeColumn(before, { sheet: 0, column: 0 })))).toEqual([["1"], ["2"], [""], [""]]);
  });
  it("leaves every other cell as it was, for 500 sheets", () => {
    let seed = 11;
    const next = (below: number): number => (seed = (seed * 48271) % 2147483647) % below;
    const pieces = ["", " ", "a,b", 'a"b', "# x", "two\nlines", '=1&""', "=A1", "x"];
    for (let round = 0; round < 500; round++) {
      // The header comes first. "=A1" may change with a move, so only its place is looked at.
      let cells = Array.from({ length: 1 + next(4) }, (_, row) => Array.from({ length: 1 + next(3) }, (_, column) => (row ? "" : `C${column}`)));
      const width = cells[0]?.length ?? 0;
      cells = cells.map((row) => Array.from({ length: width }, (_, column) => row[column] ?? ""));
      let text = `# S\n${cells.map((row) => (width === 1 && !row[0] ? '""' : row.join(","))).join("\n")}${next(2) ? "\n" : ""}`;
      for (let step = 0; step < 10; step++) {
        const wide = cells[0]?.length ?? 0, high = cells.length - 1, action = next(5);
        if (action === 0) {
          const row = next(high + 1);
          text = applyChanges(text, insertRow(text, { sheet: 0, row }));
          cells.splice(row + 1, 0, Array.from({ length: wide }, () => ""));
        } else if (action === 1 && high > 0) {
          const row = next(high);
          text = applyChanges(text, removeRow(text, { sheet: 0, row }));
          cells.splice(row + 1, 1);
        } else if (action === 2) {
          const column = next(wide + 1);
          text = applyChanges(text, insertColumn(text, { sheet: 0, column }, "# N"));
          for (const [at, row] of cells.entries()) row.splice(column, 0, at ? "" : "# N");
        } else if (action === 3 && wide > 1) {
          const column = next(wide);
          text = applyChanges(text, removeColumn(text, { sheet: 0, column }));
          for (const row of cells) row.splice(column, 1);
        } else if (high > 0) {
          const row = next(high), column = next(wide), value = pieces[next(pieces.length)] ?? "";
          text = set(text, row, column, value);
          (cells[row + 1] as string[])[column] = value;
        }
        const plain = (rows: string[][] | undefined): string[][] | undefined => rows?.map((row) => row.map((cell) => (/^=(A|B|C|D|E|F|G|H|I|J|K|L|M|#)/.test(cell) ? "a reference" : cell)));
        const { sheets, problems } = parseSheet(text);
        expect({ names: sheets[0]?.columns.map(({ name }) => name), rows: plain(sheets[0]?.rows), sheets: sheets.length, problems }).toEqual({ names: cells[0], rows: plain(cells.slice(1)), sheets: 1, problems: [] });
      }
    }
  });
  it("moves only the references of that sheet, also in quotes and past the limits", () => {
    const two = '# S\nA\n1\n"=IF(A2=""a,b"",A2,0)"\n# T\nB\n=B2';
    expect(applyChanges(two, insertRow(two, { sheet: 0, row: 0 }))).toBe('# S\nA\n""\n1\n"=IF(A3=""a,b"",A3,0)"\n# T\nB\n=B2');
    const long = `A\n${"1\n".repeat(5500)}=A3`;
    expect(applyChanges(long, removeRow(long, { sheet: 0, row: 0 })).endsWith("\n=A2")).toBe(true);
  });
});
