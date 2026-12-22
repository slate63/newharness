import { strToU8, zipSync } from "fflate";
import { expect, it } from "vitest";
import { extractText } from "./extract.ts";

const firstRow = async (...shared: string[]) => {
  const cells = shared.map((_, index) => `<c r="${String.fromCharCode(65 + index)}1" t="s"><v>${index}</v></c>`).join("");
  const parts = { "xl/workbook.xml": `<sheets><sheet name="One"/></sheets>`, "xl/sharedStrings.xml": `<sst>${shared.join("")}</sst>`, "xl/worksheets/sheet1.xml": `<row r="1">${cells}</row>` };
  const bytes = zipSync(Object.fromEntries(Object.entries(parts).map(([path, text]) => [path, strToU8(text)])));
  const result = await extractText(bytes, "book.xlsx");
  return result.kind === "text" ? result.text.split("\n").slice(1).join("\n") : result.kind;
};

it("reads plain, spaced, empty and rich shared strings from a workbook", async () => {
  expect(await firstRow("<si><t>Rent &amp; food</t></si>", '<si><t xml:space="preserve">a  b</t></si>', "<si/>", "<si><r><rPr><b/></rPr><t>Bo</t></r><r><t/></r><r><t>ld</t></r></si>")).toBe("Rent & food | a  b |  | Bold");
});
it("keeps escaped markup as typed and leaves no pieces of broken tags", async () => {
  expect(await firstRow("<si><t>&lt;b&gt; tag</t></si>", "<si><t><scr<b>ipt>x</t></si>", "<si><t>x<script</t></si>")).toBe("<b> tag |  | ");
});
