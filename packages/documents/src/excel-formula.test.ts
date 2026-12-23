import { expect, it } from "vitest";
import { excelFormula } from "./excel-formula.ts";

const written = (source: string, column = -1): string | null => excelFormula(source, ({ left, right }) => left <= column && column <= right);

it("writes a formula as Excel keeps it, with its brackets, fixed places and newer functions", () => {
  expect(written("=sum( b2 : b3 )")).toBe("SUM(B2:B3)");
  expect(written("=(A2+$B$3)*2-(C4-(D5-1))")).toBe("(A2+$B$3)*2-(C4-(D5-1))");
  expect(written("=-2^2+50%-(1+2)%")).toBe("-2^2+50%-(1+2)%");
  expect(written("=2^(3^2)&-(-1)")).toBe("2^(3^2)&-(-1)");
  expect(written('=CONCAT("a ""b""",DAYS(TODAY(),A2),TRUE)')).toBe('_xlfn.CONCAT("a ""b""",_xlfn.DAYS(TODAY(),A2),TRUE)');
  expect(written("=IF(A2>=1,,1e21)")).toBe("IF(A2>=1,,1E+21)");
  expect(written("=#REF!+ZZZ1+A9999999")).toBe("#REF!+#REF!+#REF!");
});

it("compares with yes and no as Excel does, where a column holds them", () => {
  expect(written('=IF(C2="yes",1,0)', 2)).toBe("IF(C2=TRUE,1,0)");
  expect(written('="No"<>$C$2', 2)).toBe("FALSE<>$C$2");
  expect(written('=COUNTIF(C2:C9,"yes")+SUMIF(C2:C9,"<>no",B2:B9)+COUNTIF(C2:C9,"=yes")', 2)).toBe('COUNTIF(C2:C9,TRUE)+SUMIF(C2:C9,"<>"&FALSE,B2:B9)+COUNTIF(C2:C9,TRUE)');
  expect(written('=COUNTIF(A2:A9,"yes")&(A2="yes")', 2)).toBe('COUNTIF(A2:A9,"yes")&(A2="yes")');
});

it("gives nothing for what Excel would refuse, warn of or fetch", () => {
  for (const source of [
    "=cmd|'/c calc'!A1", "=SUM(A1", "=1 2", "=", "=NOPE(1)", "=name", "=A0+NOPE", "='C:\\[x.xls]a'!A1", '=HYPERLINK("https://example.com")', '=WEBSERVICE("https://example.com")', "=[x]a!A1",
    "=ABS(1,2)", "=ABS()", "=COUNTIF(3,1)", "=SUMIF(A1:A2,1,3)", "=#CYCLE!", "=1e999", "=1e-320", `="${"x".repeat(256)}"`, `=SUM(${"1,".repeat(255)}1)`, '="_x0022_&A1"',
    `=${"ABS(".repeat(65)}1${")".repeat(65)}`, `=${".5+".repeat(2000)}1`,
  ]) expect(written(source), source.slice(0, 60)).toBeNull();
  expect(written(`=${"ABS(".repeat(64)}1${")".repeat(64)}`)).not.toBeNull();
});
