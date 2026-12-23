import { unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { extractText } from "../../knowledge/extract.ts";
import type { ExportInput } from "./run-export.ts";
import { workbook } from "./workbook.ts";

const make = (content: string) => workbook({ type: "sheet", title: "Plan", language: "", content, format: "xlsx", paper: "a4", pictures: [], today: "2026-12-22" } satisfies ExportInput);
async function read(content: string) {
  const { bytes, lost } = await make(content);
  const parts = Object.fromEntries(Object.entries(unzipSync(bytes)).map(([name, part]) => [name, Buffer.from(part).toString()]));
  const part = (name: string): string => parts[name] ?? "";
  const sheet = part("xl/worksheets/sheet1.xml");
  /** A cell without its style. */
  const cell = (place: string): string | undefined => new RegExp(`<c r="${place}"[^>]*?(?:/>|>.*?</c>)`, "s").exec(sheet)?.[0].replace(/ s="\d+"/, "");
  const formatOf = (place: string): string => {
    const style = Number(new RegExp(`<c r="${place}" s="(\\d+)"`).exec(sheet)?.[1] ?? 0);
    return [...(/<cellXfs.*?<\/cellXfs>/s.exec(part("xl/styles.xml"))?.[0] ?? "").matchAll(/<xf .*?(?:\/>|<\/xf>)/gs)][style]?.[0] ?? "";
  };
  return { parts, part, sheet, cell, formatOf, lost };
}
const namesIn = (workbookPart: string): string[] => [...workbookPart.matchAll(/<sheet name="([^"]*)"/g)].map(([, name = ""]) => name);

describe("an Excel file of a sheet", () => {
  it("holds formulas with their results, and numbers, dates and yes or no as such", async () => {
    const { cell, formatOf, part, sheet, lost } = await read("Name,Paid [number],Due [date],Done [yes/no]\nAda,3,2026-12-22,yes\nBob,6,=TODAY(),\nAll,=SUM(B2:B3),,=B2>1");
    expect(cell("B4")).toBe('<c r="B4"><f>SUM(B2:B3)</f><v>9</v></c>');
    expect(cell("C2")).toBe('<c r="C2"><v>46378</v></c>');
    expect(cell("C3")).toBe('<c r="C3"><f>TODAY()</f><v>46378</v></c>');
    expect(formatOf("C2")).toContain('numFmtId="164"');
    expect(formatOf("C3")).toContain('numFmtId="164"');
    expect(part("xl/styles.xml")).toContain('<numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/>');
    expect([cell("D2"), cell("D3"), cell("D4")]).toEqual(['<c r="D2" t="b"><v>1</v></c>', '<c r="D3" t="b"><v>0</v></c>', '<c r="D4" t="b"><f>B2&gt;1</f><v>1</v></c>']);
    expect(cell("C4")).toBeUndefined();
    expect(cell("A2")).toBe('<c r="A2" t="inlineStr"><is><t xml:space="preserve">Ada</t></is></c>');
    expect(part("xl/workbook.xml")).toContain('fullCalcOnLoad="1"');
    expect(sheet).toContain('state="frozen"');
    expect(formatOf("A1")).toContain('fontId="1"');
    expect(lost).toEqual([]);
  });

  it("can be read again by the server", async () => {
    const { bytes, name, mediaType } = await make("# One & two\nName,Paid [number]\n<b>,3\n");
    expect([name, mediaType]).toEqual(["Plan.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]);
    expect(await extractText(bytes, name)).toEqual({ kind: "text", text: "## One & two\nName | Paid\n<b> | 3" });
  });

  it("gives sheets names that Excel takes and that differ", async () => {
    const long = "x".repeat(40);
    const { part, parts } = await read(["a/b", "A:b", "[]", "'q'", "History", long, long, `${"y".repeat(30)}😀`, "Tab\u0001 <&>"].map((name) => `# ${name}\nX\n`).join(""));
    expect(namesIn(part("xl/workbook.xml"))).toEqual(["a b", "A b (2)", "Sheet 3", "q", "History (2)", "x".repeat(31), `${"x".repeat(27)} (2)`, "y".repeat(30), "Tab &lt;&amp;&gt;"]);
    expect(Object.keys(parts).filter((name) => name.includes("worksheets"))).toHaveLength(9);
    expect(Object.keys(parts)[0]).toBe("[Content_Types].xml");
  });

  it("offers the choices of a column, or says that it cannot", async () => {
    const { sheet, lost } = await read(`S [open|"done" & x],"T [Berlin, DE|Rome]",U [${"abcdefghi|".repeat(3)}${"x".repeat(250)}]\n"open",Rome,\n`.replace('S [open|"done" & x]', '"S [open|""done"" & x]"'));
    expect(sheet).toContain('sqref="A2:A1048576"><formula1>"open,""done"" &amp; x"</formula1>');
    expect(sheet).toContain('<dataValidations count="1">');
    expect(lost).toEqual(['The choices of "T" are not offered as a list, because Excel cannot hold them.', 'The choices of "U" are not offered as a list, because Excel cannot hold them.']);
  });

  it("never turns a text into a formula, and no formula into one that reaches out", async () => {
    const { parts, cell, formatOf, lost } = await read(`A,B\n" =1","=cmd|'/c calc'!A1"\n@x,"=HYPERLINK(""https://example.com"",""y"")"\n+1 x,=B4\nplain,=SUM(B2`);
    expect(Object.values(parts).join("")).not.toMatch(/<f>(?!B4<)|externalLink|ddeLink|<hyperlink/);
    expect(cell("B2")).toContain("<t xml:space=\"preserve\">=cmd|'/c calc'!A1</t>");
    for (const place of ["A2", "B2", "A3", "B3", "A4", "B4", "B5"]) expect(formatOf(place), place).toContain('quotePrefix="1"');
    expect(formatOf("A5")).not.toContain("quotePrefix");
    expect(lost).toEqual(["4 formulas are in the file as text, because Excel would not take them."]);
  });

  it("holds any character, and texts as long as Excel takes", async () => {
    const { cell, lost } = await read(`A\n"a\u0001<&>\r\nb\uFFFF\uD800_x0041_😀"\n${"x".repeat(32_766)}😀\n`);
    expect(cell("A2")).toBe('<c r="A2" t="inlineStr"><is><t xml:space="preserve">a&lt;&amp;&gt;\nb_x005F_x0041_😀</t></is></c>');
    expect(cell("A3")).toContain(`>${"x".repeat(32_766)}</t>`);
    expect(lost).toEqual(["1 text is cut, because a cell in Excel holds up to 32,767 characters."]);
  });

  it("keeps as text the days that Excel counts otherwise or not at all", async () => {
    const { cell, lost } = await read("D [date]\n1900-03-01\n1900-02-28\n=A2-1\n");
    expect(cell("A2")).toBe('<c r="A2"><v>61</v></c>');
    expect(cell("A3")).toContain("1900-02-28</t>");
    expect(cell("A4")).toBe('<c r="A4" t="str"><f>A2-1</f><v>1900-02-28</v></c>');
    expect(lost).toEqual(["1 date before March 1900 is in the file as text, because Excel counts such days otherwise."]);
  });

  it("asks yes or no of a column as Excel does, and gives errors and empty results", async () => {
    const { cell } = await read('Done [yes/no],N,R\nyes,=A2="yes","=COUNTIF(A2:A3,""yes"")"\n,=1/0,=N9\n,"=IF(TRUE,)","=IF(B2=""yes"",1,2)"');
    expect(cell("B2")).toBe('<c r="B2" t="b"><f>A2=TRUE</f><v>1</v></c>');
    expect(cell("C2")).toBe('<c r="C2"><f>COUNTIF(A2:A3,TRUE)</f><v>1</v></c>');
    expect(cell("B3")).toBe('<c r="B3" t="e"><f>1/0</f><v>#DIV/0!</v></c>');
    expect(cell("B4")).toBe('<c r="B4" t="str"><f>IF(TRUE,)</f><v></v></c>');
    expect(cell("C4")).toBe('<c r="C4"><f>IF(B2=TRUE,1,2)</f><v>1</v></c>');
  });

  it("makes a file of an empty sheet, and says what is past the limits", async () => {
    expect(namesIn((await read("")).part("xl/workbook.xml"))).toEqual(["Sheet 1"]);
    expect((await read(`A\n${"x\n".repeat(5001)}`)).lost).toEqual(["Only the first 5,000 rows are read."]);
  });
});
