import { type Column, dayOf, excelFormula, lettersOf, type Value, valueText } from "@newharness/documents";
import { packContainer } from "./container.ts";
import { fileName } from "./file-name.ts";
import { counted, distinct, isFormula, type ReadSheet, readSheets } from "./read-sheets.ts";
import type { Writer } from "./run-export.ts";

const limits = { text: 32_767, sheetName: 31, choices: 255, lines: 1_048_576, /** Of a column, in characters. */ narrowest: 9, widest: 50 };
/** 1900-03-01. Excel believes that there was a 29 February 1900, so days before are counted otherwise. */
const firstDay = 61;

const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships", packages = "http://schemas.openxmlformats.org/package/2006";
const marks: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
/** Text for a part. What XML cannot hold goes, and what Excel would read as the number of a character stays as it is written. */
const xml = (text: string): string => text.replace(/[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, "").replace(/_(?=x[\da-f]{4}_)/gi, "_x005F_").replace(/[&<>"]/g, (mark) => marks[mark] ?? "");

/** The looks of cells, by their place in `styles`. A prefixed text stays a text when somebody edits its cell. */
const look = { plain: 0, heading: 1, prefixedHeading: 2, date: 3, prefixed: 4, lines: 5, prefixedLines: 6 };
const wrapped = 'applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf>';
const styles = `${head}<styleSheet xmlns="${main}"><numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/></numFmts>`
  + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>'
  + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
  + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="7"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
  + ['fontId="1" applyFont="1" ', 'fontId="1" applyFont="1" quotePrefix="1" '].map((kind) => `<xf numFmtId="0" fillId="0" borderId="0" xfId="0" ${kind}${wrapped}`).join("")
  + '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" quotePrefix="1"/>'
  + ["", 'quotePrefix="1" '].map((kind) => `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" ${kind}${wrapped}`).join("")
  + '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';

/** What Excel would take for a formula if somebody typed it. */
const looksLikeFormula = (text: string): boolean => /^[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠]/u.test(text);

/** Writes the sheets and counts what is not in them as it is on the screen. */
class SheetWriter {
  #cut = 0;
  #refused = 0;
  #early = 0;
  readonly #lists: string[] = [];

  get lost(): string[] {
    return [
      ...counted(this.#refused, "formula is in the file as text, because Excel would not take it.", "formulas are in the file as text, because Excel would not take them."),
      ...counted(this.#cut, "text is cut, because a cell in Excel holds up to 32,767 characters.", "texts are cut, because a cell in Excel holds up to 32,767 characters."),
      ...counted(this.#early, "date before March 1900 is in the file as text, because Excel counts such days otherwise.", "dates before March 1900 are in the file as text, because Excel counts such days otherwise."),
      ...this.#lists,
    ];
  }

  #text(place: string, text: string, heading = false): string {
    const lines = text.replace(/\r\n?/g, "\n"), prefixed = looksLikeFormula(lines);
    if (lines.length > limits.text) this.#cut++;
    const style = heading ? (prefixed ? look.prefixedHeading : look.heading) : lines.includes("\n") ? (prefixed ? look.prefixedLines : look.lines) : prefixed ? look.prefixed : look.plain;
    return `<c r="${place}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(lines.slice(0, limits.text))}</t></is></c>`;
  }

  /** `formula` is written as it stands in the file, with `value` as its last result. */
  #value(place: string, value: Value, formula: string | null): string {
    const cell = (type: string, content: string, style = look.plain): string => `<c r="${place}" s="${style}"${type && ` t="${type}"`}>${formula === null ? "" : `<f>${xml(formula)}</f>`}<v>${content}</v></c>`;
    const text = (content: string): string => (formula === null ? this.#text(place, content) : cell("str", xml(content)));
    switch (value.kind) {
      case "empty": return formula === null ? "" : text("");
      case "number": return cell("", String(value.number));
      case "date": {
        const day = dayOf(value.date) ?? 0;
        if (day >= firstDay) return cell("", String(day), look.date);
        if (formula === null) this.#early++;
        return text(value.date);
      }
      case "yes-no": return cell("b", value.yes ? "1" : "0");
      case "text": return text(value.text);
      case "error": return cell("e", value.error);
    }
  }

  /** The list that a column of choices offers in its cells. */
  #choices({ name, kind, choices }: Column, letters: string): string {
    if (kind !== "choice" || choices.length === 0) return "";
    const list = choices.join(",").replaceAll('"', '""');
    if (choices.some((choice) => choice.includes(",")) || list.length > limits.choices || /_x[\da-f]{4}_/i.test(list)) {
      this.#lists.push(`The choices of "${name.slice(0, 60)}" are not offered as a list, because Excel cannot hold them.`);
      return "";
    }
    // Another value is asked about and not refused, as in the app.
    return `<dataValidation type="list" errorStyle="warning" allowBlank="1" showErrorMessage="1" sqref="${letters}2:${letters}${limits.lines}"><formula1>"${xml(list).replaceAll("&quot;", '"')}"</formula1></dataValidation>`;
  }

  write({ columns, rows, values }: ReadSheet, first: boolean): string {
    const letters = columns.map((_, column) => lettersOf(column)), widths = columns.map(({ name, kind }) => Math.max(name.length + 2, kind === "date" ? 11 : 0));
    const isYesNo = ({ top, bottom, left, right }: { top: number; bottom: number; left: number; right: number }): boolean => (top === bottom && left === right ? values[top - 1]?.[left]?.kind === "yes-no" : columns.slice(left, right + 1).some(({ kind }) => kind === "yes/no"));
    const lines = rows.map((row, line) => {
      const cells = row.map((source, column) => {
        const place = `${letters[column] ?? ""}${line + 2}`, value = values[line]?.[column] ?? { kind: "empty" };
        // A circle would make Excel warn each time the file is opened.
        const formula = isFormula(source) && !(value.kind === "error" && value.error === "#CYCLE!") ? excelFormula(source, isYesNo) : null;
        const refused = isFormula(source) && formula === null;
        if (refused) this.#refused++;
        const end = value.kind === "text" ? value.text.indexOf("\n") : -1;
        widths[column] = Math.max(widths[column] ?? 0, (end < 0 ? valueText(value).length : end) + 1);
        return refused ? this.#text(place, source) : this.#value(place, value, formula);
      }).join("");
      return cells && `<row r="${line + 2}">${cells}</row>`;
    });
    const heading = columns.map(({ name }, column) => this.#text(`${letters[column] ?? ""}1`, name, true)).join("");
    const lists = columns.map((column, index) => this.#choices(column, letters[index] ?? "")).filter(Boolean);
    return `${head}<worksheet xmlns="${main}"><sheetViews><sheetView${first ? ' tabSelected="1"' : ""} workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>`
      + (columns.length > 0 ? `<cols>${widths.map((width, column) => `<col min="${column + 1}" max="${column + 1}" width="${Math.min(Math.max(width, limits.narrowest), limits.widest)}" customWidth="1"/>`).join("")}</cols>` : "")
      + `<sheetData>${heading && `<row r="1">${heading}</row>`}${lines.join("")}</sheetData>${lists.length > 0 ? `<dataValidations count="${lists.length}">${lists.join("")}</dataValidations>` : ""}</worksheet>`;
  }
}

/** Names as Excel allows them. "History" is a sheet of its own there. */
function sheetNames(names: string[]): string[] {
  const allowed = names.map((name, index) => name.replace(/[:\\/?*[\]]/g, " ").replace(/\p{Cc}/gu, "").replace(/ +/g, " ").replace(/^[' ]+|[' ]+$/g, "") || `Sheet ${index + 1}`);
  const cut = (name: string, most: number): string => (name.length > most ? name.slice(0, most).replace(/[\uD800-\uDBFF]$/, "").replace(/[' ]+$/, "") : name);
  return distinct(allowed, (name, addition) => cut(name, limits.sheetName - addition.length) + addition, ["History"]);
}

const relations = (all: [type: string, target: string][]): string => `${head}<Relationships xmlns="${packages}/relationships">${all.map(([type, target], index) => `<Relationship Id="rId${index + 1}" Type="${office}/${type}" Target="${target}"/>`).join("")}</Relationships>`;

export const workbook: Writer = async (input) => {
  const { names, sheets, lost } = readSheets(input), writer = new SheetWriter();
  const bytes: Uint8Array[] = [];
  for (const sheet of sheets) bytes.push(Buffer.from(writer.write(sheet, bytes.length === 0)));
  // A file without any sheet is no Excel file.
  if (bytes.length === 0) bytes.push(Buffer.from(writer.write({ name: "", columns: [], rows: [], values: [] }, true)));
  const written = sheetNames(names.length > 0 ? names : [""]);

  const type = "application/vnd.openxmlformats-officedocument.spreadsheetml", files = bytes.map((_, index) => `worksheets/sheet${index + 1}.xml`);
  const parts: [name: string, content: string | Uint8Array][] = [
    ["[Content_Types].xml", `${head}<Types xmlns="${packages}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/>${files.map((file) => `<Override PartName="/xl/${file}" ContentType="${type}.worksheet+xml"/>`).join("")}<Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/></Types>`],
    ["_rels/.rels", relations([["officeDocument", "xl/workbook.xml"]])],
    // Whoever opens the file gets results of its own, also for the date of the day.
    ["xl/workbook.xml", `${head}<workbook xmlns="${main}" xmlns:r="${office}"><bookViews><workbookView/></bookViews><sheets>${written.map((name, index) => `<sheet name="${xml(name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`],
    ["xl/_rels/workbook.xml.rels", relations([...files.map((file): [string, string] => ["worksheet", file]), ["styles", "styles.xml"]])],
    ["xl/styles.xml", styles],
    ...bytes.map((sheet, index): [string, Uint8Array] => [`xl/${files[index] ?? ""}`, sheet]),
  ];
  return { name: fileName(input.title, "xlsx"), mediaType: `${type}.sheet`, bytes: await packContainer(parts.map(([name, content]) => ({ name, bytes: typeof content === "string" ? Buffer.from(content) : content }))), lost: [...lost, ...writer.lost] };
};
