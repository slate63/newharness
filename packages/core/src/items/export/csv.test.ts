import { unzipSync } from "fflate";
import { expect, it } from "vitest";
import { csv } from "./csv.ts";
import type { ExportInput } from "./run-export.ts";

const input = (content: string): ExportInput => ({ type: "sheet", title: "Plan", language: "", content, format: "csv", paper: "a4", pictures: [], today: "2026-12-22" });
const textOf = async (content: string): Promise<string> => Buffer.from((await csv(input(content))).bytes).toString();
/** The cells of one column of texts. */
const cells = async (...texts: string[]): Promise<string[]> => (await textOf(`T,N\n${texts.map((text) => `"${text.replaceAll('"', '""')}",x`).join("\n")}`)).split(",x\r\n").slice(0, -1).map((cell, index) => (index === 0 ? cell.split("\r\n").slice(1).join("\r\n") : cell));

it("writes results instead of formulas, and says so", async () => {
  const { bytes, ...file } = await csv(input('Name,Paid [number],On [date],Done [yes/no]\n"Ada, B ""x""",3,2026-12-22,yes\nBob,-3,=TODAY(),\nAll,=SUM(B2:B3),,no'));
  expect(file).toEqual({ name: "Plan.csv", mediaType: "text/csv; charset=utf-8", lost: ["The file holds the results of the formulas, not the formulas."] });
  expect(Buffer.from(bytes).toString()).toBe('\uFEFFName,Paid,On,Done\r\n"Ada, B ""x""",3,2026-12-22,yes\r\nBob,-3,2026-12-22,no\r\nAll,0,,no\r\n');
});

it("puts an apostrophe before a text that a program would run, never before a number", async () => {
  expect(await cells("=cmd|x", "+1 234", "@SUM(A1)", "-x", "  =1", "\uFEFF=1", "＝1", "\tx", "-3", "+4.5", "a=b", "a@b.example")).toEqual(["'=cmd|x", "'+1 234", "'@SUM(A1)", "'-x", "'  =1", "'\uFEFF=1", "'＝1", "'\tx", "-3", "+4.5", "a=b", "a@b.example"]);
  expect((await csv(input("Name\n=1+1\n"))).lost).toHaveLength(1);
  const { bytes, lost } = await csv(input('=x,b\n"=""=""&""cmd|x""",@y\n'));
  expect(Buffer.from(bytes).toString()).toBe("\uFEFF'=x,b\r\n'=cmd|x,'@y\r\n");
  expect(lost).toContain("3 texts got an apostrophe, because a program could take them for formulas.");
});

it("also where a program that parts cells at semicolons or tabs would begin a new one", async () => {
  expect(await cells("a;=cmd|x", "a\t@x", "a; b", "a;\n =1")).toEqual(["a;'=cmd|x", "a\t'@x", "a; b", "\"a;\n' =1\""]);
  expect(await textOf(`A\n"${"\t ".repeat(200_000)}"`)).toHaveLength(400_007);
});

it("gives several sheets as one file each, under names that differ", async () => {
  const { bytes, name, mediaType } = await csv(input("# a/b\nX\n1\n# A:b\nY\n2\n# ..\nZ\n"));
  expect([name, mediaType]).toEqual(["Plan.zip", "application/zip"]);
  const files = Object.entries(unzipSync(bytes)).map(([path, text]) => [path, Buffer.from(text).toString()]);
  expect(files).toEqual([["ab.csv", "\uFEFFX\r\n1\r\n"], ["Ab (2).csv", "\uFEFFY\r\n2\r\n"], ["...csv", "\uFEFFZ\r\n"]]);
});

it("takes an empty text, and says what is past the limits", async () => {
  expect(await textOf("")).toBe("\uFEFF");
  expect((await csv(input(`A\n${"x\n".repeat(5001)}`))).lost).toEqual(["Only the first 5,000 rows are read."]);
});
