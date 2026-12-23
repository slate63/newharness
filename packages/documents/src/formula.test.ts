import { describe, expect, it } from "vitest";
import { moveReferences, type Value, valueText } from "./formula.ts";
import { evaluate, parseSheet } from "./sheet.ts";

const quoted = (cell: string): string => `"${cell.replaceAll('"', '""')}"`;
const table = `Name,Paid [number],Due [date],Done [yes/no],Note
Ada,3,2026-12-20,yes,x
Bob,5,2026-12-25,no,X
Cy,,,,7`;

function values(text: string, today = "2026-12-22"): Value[][] {
  const [sheet] = parseSheet(text).sheets;
  if (!sheet) throw new Error("No sheet was read.");
  return evaluate(sheet, { today });
}
/** What a formula in a line of its own below the table shows. */
const shown = (formula: string): string => valueText(values(`${table}\n${quoted(formula)}`).at(-1)?.[0] ?? { kind: "empty" });
const expectAll = (cases: Record<string, string>): void => {
  for (const [formula, result] of Object.entries(cases)) expect(shown(formula), formula).toBe(result);
};

describe("calculating", () => {
  it("follows the order of the signs as Excel does", () => {
    expectAll({
      "=1+2*3": "7", "=(1+2)*3": "9", "=-2^2": "4", "=2^3^2": "64", "=2^-1": "0.5", "=10-3-2": "5", "=50%": "0.5", "=200*5%": "10", "=--3": "3", "=1.5e2": "150", "=.5+1": "1.5",
      '="a"&1+1': "a2", "=1+1=2": "yes", "=1<>1": "no", "=2>=2": "yes", "=2<=1": "no", "= 1 + 1 ": "2", '="say ""hi"""': 'say "hi"', "=TRUE": "yes",
    });
  });
  it("shows twelve digits, so that small errors of the computer are not seen", () => {
    expectAll({ "=0.1+0.2": "0.3", "=1/3": "0.333333333333", '="a"&(0.1+0.2)': "a0.3", "=0.1+0.2=0.3": "yes", "=0*-1": "0" });
    expect(values("A [number]\n1234567890123")[0]?.[0]).toEqual({ kind: "number", number: 1234567890123 });
  });
  it("reads cells and ranges, with or without dollar signs", () => {
    expectAll({ "=B2*2": "6", "=$B$2+b3": "8", "=B1": "Paid", "=SUM(B2:B4)": "8", "=SUM(B4:B2)": "8", "=SUM($B$1:B$4)": "8", "=SUM(B2 : B3)": "8", "=E4*2": "14", "=A2:A3": "#VALUE!" });
  });
  it("names what is wrong", () => {
    expectAll({
      "=1/0": "#DIV/0!", "=0^-1": "#DIV/0!", "=NOPE(1)": "#NAME?", "=nope": "#NAME?", "=Z99": "#REF!", "=A0": "#REF!", "=SUM(B2:B99)": "#REF!", "=#REF!+1": "#REF!", "=A2+1": "#VALUE!", "=(-8)^0.5": "#VALUE!", "=9^9^9^9": "#VALUE!",
      "=": "#VALUE!", "=1+": "#VALUE!", "=(1": "#VALUE!", "=1)": "#VALUE!", '="a': "#VALUE!", "=1 2": "#VALUE!", "=B2:B3:B4": "#VALUE!", "=ABS()": "#VALUE!", "=ABS(1,2)": "#VALUE!", "=SUM(1;2)": "#VALUE!",
    });
  });
  it("takes the names of the language's own things as plain names", () => {
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty", "eval", "Function"]) expectAll({ [`=${name}`]: "#NAME?", [`=${name}(1)`]: "#NAME?" });
    expect(values("constructor,__proto__\ntoString,=A1&B1&A2")[0]?.[1]).toEqual({ kind: "text", text: "constructor__proto__toString" });
  });
  it("adds up and counts", () => {
    expectAll({
      "=SUM(B4:B4)": "0", "=AVERAGE(B4:B4)": "#DIV/0!", "=AVERAGE(B2:B4)": "4", "=MIN(B2:B4)": "3", "=MAX(B2:B4,9)": "9", "=MIN(B4)": "0", "=COUNT(B2:B4)": "2", "=COUNT(A2:B3,1,1/0)": "3", "=COUNTA(A2:B4)": "5", "=SUM(A2:A4)": "0",
      '=SUM("3",TRUE)': "4", "=SUM(B2:B3,1/0)": "#DIV/0!", "=sum(b2:b3)": "8", "=MAX(C2:C4)": "2026-12-25",
    });
  });
  it("counts and adds up what meets a condition", () => {
    expectAll({
      '=COUNTIF(B2:B4,">3")': "1", '=COUNTIF(B2:B4,">=3")': "2", "=COUNTIF(B2:B4,5)": "1", '=COUNTIF(B2:B4,"<>3")': "2", '=COUNTIF(E2:E4,"x")': "2", "=COUNTIF(E2:E4,7)": "1", '=COUNTIF(B2:B4,"")': "1", '=COUNTIF(D2:D4,"yes")': "1", '=COUNTIF(D2:D4,"no")': "2",
      '=COUNTIF(C2:C4,"<2026-12-22")': "1", '=COUNTIF(A2:A4,">1")': "0", '=SUMIF(A2:A4,"Bob",B2:B4)': "5", '=SUMIF(B2:B4,">1")': "8", '=SUMIF(A2:A4,"Bob",B2:B3)': "#VALUE!", "=COUNTIF(5,5)": "#VALUE!",
    });
  });
  it("decides", () => {
    expectAll({
      '=IF(B2>2,"much","little")': "much", "=IF(FALSE,1)": "no", "=IF(TRUE,1,1/0)": "1", '=IF(D2="yes",1,2)': "1", '=IF(D4="yes",1,2)': "2", '=IF(B4="","none",B4)': "none", "=IF(D2,1,2)": "1", '=IF("a",1,2)': "#VALUE!", '=IF(C2<"2026-12-22","late","")': "late",
      "=IFERROR(1/0,7)": "7", "=IFERROR(1,7)": "1", "=IFERROR(NOPE(1),7)": "7", "=AND(TRUE,B2=3)": "yes", "=AND(D2:D3)": "no", "=OR(D2:D3)": "yes", "=OR(A2:A3)": "#VALUE!", "=NOT(D3)": "yes", '="A"="a"': "yes", '=1="a"': "no", '=1<"a"': "yes",
    });
  });
  it("rounds, and works with parts of numbers", () => {
    expectAll({ "=ROUND(2.5,0)": "3", "=ROUND(-2.5,0)": "-3", "=ROUND(1.005,2)": "1.01", "=ROUND(1234,-2)": "1200", "=ROUND(1.5,400)": "1.5", "=ROUND(5,-400)": "0", "=ABS(-3)": "3", "=MOD(7,3)": "1", "=MOD(-7,3)": "2", "=MOD(1,0)": "#DIV/0!" });
  });
  it("works with days", () => {
    expectAll({ "=TODAY()": "2026-12-22", "=DAYS(TODAY(),C2)": "2", "=C2+7": "2026-12-27", "=C3-C2": "5", "=C2*1": "46376", '=DAYS("2024-03-01","2024-02-28")': "2", "=C2+1e9": "#VALUE!", "=DAYS(A2,C2)": "#VALUE!" });
    expect(values("Due [date],Days [number]\n=TODAY()+1,=TODAY()\n=46378,=A2-1")).toEqual([
      [{ kind: "date", date: "2026-12-23" }, { kind: "number", number: 46378 }],
      [{ kind: "date", date: "2026-12-22" }, { kind: "number", number: 46378 }],
    ]);
  });
  it("puts texts together", () => {
    expectAll({ '=CONCAT(A2:A3,"!",B2)': "AdaBob!3", "=LEN(A2)": "3", "=LEN(B4)": "0", "=D2&C2": "yes2026-12-20" });
  });
});

describe("formulas that need each other", () => {
  it("calculates them in the right order, wherever they stand", () => {
    expect(values("Name,Paid [number]\nAda,3\nBob,=B2*2\nAll,=SUM(B2:B3)").map((row) => row[1])).toEqual([3, 6, 9].map((number) => ({ kind: "number", number })));
    expect(values("A,B,C\n=B2+1,=C2+1,=1")[0]?.map(valueText)).toEqual(["3", "2", "1"]);
  });
  it("marks each cell of a circle, and nothing that a formula beside it can catch", () => {
    expect(values("Name,Paid [number]\nAda,=B2")[0]?.[1]).toEqual({ kind: "error", error: "#CYCLE!" });
    // C belongs to the circle by a second way only.
    expect(values('A,B,C,D,E\n"=B2+C2",=A2,"=IFERROR(B2,1)","=IFERROR(A2,5)",=C2')[0]?.map(valueText)).toEqual(["#CYCLE!", "#CYCLE!", "#CYCLE!", "5", "#CYCLE!"]);
  });
  it("follows a chain through every row", () => {
    const rows = Array.from({ length: 4999 }, (_, row) => `=A${row + 3}+1`);
    expect(values(`A\n${rows.join("\n")}\n1`)[0]?.[0]).toEqual({ kind: "number", number: 5000 });
  });
});

describe("formulas made to keep the computer busy", () => {
  it("stops at the limit of visits, and goes on with formulas that need few", () => {
    const rows = Array.from({ length: 5000 }, (_, row) => `1,=SUM(A$2:A${row + 2})`);
    const start = performance.now(), result = values(`A [number],B\n${rows.join("\n")}`);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(result[99]?.[1]).toEqual({ kind: "number", number: 100 });
    expect(result[4999]?.[1]).toEqual({ kind: "error", error: "#VALUE!" });
  });
  it("does not let a text grow without end", () => {
    const rows = Array.from({ length: 200 }, (_, row) => `=A${row + 2}&A${row + 2}`);
    expect(values(`A\nabcdefgh\n${rows.join("\n")}`).at(-1)?.[0]).toEqual({ kind: "error", error: "#VALUE!" });
    const long = `A,B\n${"x".repeat(30_000)},\n${Array.from({ length: 4000 }, () => ',"=A$2&""y"""').join("\n")}`;
    expect(values(long).at(-1)?.[1]).toEqual({ kind: "error", error: "#VALUE!" });
  });
  it("does not read a long text again for each formula", () => {
    const text = `A,B\n${"x".repeat(1_000_000)},\n${Array.from({ length: 4999 }, () => '"=A$2=""y""",').join("\n")}`;
    const start = performance.now();
    expect(values(text).at(-1)?.[0]).toEqual({ kind: "error", error: "#VALUE!" });
    expect(performance.now() - start).toBeLessThan(2000);
  });
  it("reads a hundred brackets inside each other, and long rows of signs", () => {
    expectAll({ [`=${"(".repeat(100)}1${")".repeat(100)}`]: "1", [`=${"(".repeat(101)}1${")".repeat(101)}`]: "#VALUE!", [`=${"ABS(".repeat(100)}1${")".repeat(100)}`]: "1", [`=1${"+1".repeat(4000)}`]: "4001", [`=${"-".repeat(8000)}1`]: "1", [`=1${"%".repeat(8000)}`]: "0" });
    for (const part of ["(", "-", "1+", "1^", "%", '"', "A1:", "IF(", "$", "a.", " "]) expectAll({ [`=${part.repeat(100_000)}`]: "#VALUE!" });
  });
});

describe("moving references", () => {
  const removeSecondLine = { axis: "row", at: 1, by: -1 } as const, insertSecondLine = { axis: "row", at: 1, by: 1 } as const;
  it("follows a removed line", () => {
    expect(moveReferences("=SUM(B2:B4)", removeSecondLine)).toBe("=SUM(B2:B3)");
    expect(moveReferences("=B2", removeSecondLine)).toBe("=#REF!");
    expect(moveReferences("=SUM(B2:C2)+B1+$b$3", removeSecondLine)).toBe("=SUM(#REF!)+B1+$B$2");
    expect(moveReferences("=SUM(B4:B2)+SUM(B1:B2)", removeSecondLine)).toBe("=SUM(B3:B2)+SUM(B1:B1)");
  });
  it("follows a new line and a new column, and leaves texts and names alone", () => {
    expect(moveReferences('="B2"&B2&LOG10(B1)&B2:B3', insertSecondLine)).toBe('="B2"&B3&LOG10(B1)&B3:B4');
    expect(moveReferences("=Z1+$AZ$1+A1", { axis: "column", at: 1, by: 1 })).toBe("=AA1+$BA$1+A1");
    expect(moveReferences("=SUM(A1:C1)+B1+AA1", { axis: "column", at: 1, by: -1 })).toBe("=SUM(A1:B1)+#REF!+Z1");
  });
});
