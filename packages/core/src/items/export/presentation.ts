import { markdownReader, readSlides, type ReadSlide, Work } from "@newharness/documents";
import { pictureOf } from "../../pictures/header.ts";
import { drawnAt } from "./drawn-at.ts";
import { packContainer } from "./container.ts";
import { fileName } from "./file-name.ts";
import { bodyBox, type Box, columnBoxes, firstTitleBox, fit, type Placed, sizeOf, sizes, spaceBefore, stack, step, subtitleBox, tableSize, textHeight, titleBox } from "./presentation-fit.ts";
import { escapeXml, fixedParts, layoutFile, type LayoutName, notesSize, notesXml, place, Relations, shape, slideNumber, slideXml, units } from "./presentation-parts.ts";
import { type Cell, type Paragraph, type Part, partsOf, type Picture, type Run, runsOf, type Sources } from "./presentation-text.ts";
import type { Writer } from "./run-export.ts";

/** `usual` is the size that the layout gives. Only another one is written down. */
type Type = { size: number; usual?: number | undefined };

function runXml({ text, bold, italic, strike, underline, marked, fixed, raise, link }: Run, { size, usual }: Type, names: Relations): string {
  const attributes = `${size === usual ? "" : ` sz="${size * 100}"`}${bold ? ' b="1"' : ""}${italic ? ' i="1"' : ""}${underline ? ' u="sng"' : ""}${strike ? ' strike="sngStrike"' : ""}${raise ? ` baseline="${raise > 0 ? 30_000 : -25_000}"` : ""}`;
  const inside = `${marked ? '<a:highlight><a:srgbClr val="FFF2A8"/></a:highlight>' : ""}${fixed ? '<a:latin typeface="Courier New"/><a:cs typeface="Courier New"/>' : ""}${link ? `<a:hlinkClick r:id="${names.add("hyperlink", link, true)}"/>` : ""}`;
  const look = inside ? `<a:rPr${attributes}>${inside}</a:rPr>` : attributes ? `<a:rPr${attributes}/>` : "";
  return text.split("\n").map((line) => (line ? `<a:r>${look}<a:t>${escapeXml(line)}</a:t></a:r>` : "")).join(`<a:br>${look}</a:br>`);
}
const nothing = "<a:p><a:endParaRPr/></a:p>";
/** Text whose place and bullets are those of its layout. */
const plainXml = (runs: Run[], type: Type, names: Relations): string => (runs.length ? `<a:p>${runs.map((run) => runXml(run, type, names)).join("")}</a:p>` : nothing);

function bulletXml(bullet: Paragraph["bullet"]): string {
  if (bullet === undefined) return "<a:buNone/>";
  return typeof bullet === "number" ? `<a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod" startAt="${bullet}"/>` : `<a:buFont typeface="Arial"/><a:buChar char="${bullet}"/>`;
}
function paragraphsXml(paragraphs: Paragraph[], { size, usual }: Type, names: Relations): string {
  return paragraphs.map(({ runs, level, indent, bullet }) => {
    const type = { size: sizeOf(size, level), usual: usual && sizeOf(usual, level) };
    return `<a:p><a:pPr marL="${units(step * indent)}" indent="${bullet === undefined ? 0 : units(-step)}"${level ? ` lvl="${Math.min(level, 8)}"` : ""}>${bulletXml(bullet)}</a:pPr>${runs.map((run) => runXml(run, type, names)).join("")}</a:p>`;
  }).join("") || nothing;
}

const autofit = "<a:normAutofit/></a:bodyPr><a:lstStyle/>";
const cellLine = '<a:lnB w="6350"><a:solidFill><a:schemeClr val="tx2"/></a:solidFill></a:lnB>';
/** Light, so that a link can be read on it. */
const headFill = '<a:solidFill><a:schemeClr val="bg2"/></a:solidFill>';
const sides = { left: "l", center: "ctr", right: "r" };
function tableXml(rows: Cell[][], { box, widths, heights }: Placed, size: number, names: Relations, id: number, holder: string): string {
  const cell = ({ runs, align }: Cell, first: boolean): string => {
    const text = runs.map((run) => runXml(first ? { ...run, bold: true } : run, { size }, names)).join("");
    return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="${sides[align ?? "left"]}"/>${text || `<a:endParaRPr sz="${size * 100}"/>`}</a:p></a:txBody><a:tcPr>${cellLine}${first ? headFill : ""}</a:tcPr></a:tc>`;
  };
  const lines = rows.map((cells, index) => `<a:tr h="${units(heights[index] ?? 0)}">${cells.map((each) => cell(each, index === 0)).join("")}</a:tr>`).join("");
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id - 2}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr>${holder}</p:nvPr></p:nvGraphicFramePr>${place("p:xfrm", box)}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${widths.map((width) => `<a:gridCol w="${units(width)}"/>`).join("")}</a:tblGrid>${lines}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}
const pictureXml = (box: Box, name: string, id: number, holder: string): string =>
  `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id - 2}" descr="Diagram"/><p:cNvPicPr><a:picLocks noGrp="1" noChangeAspect="1"/></p:cNvPicPr><p:nvPr>${holder}</p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="${name}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${place("a:xfrm", box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;

/** What stands above the columns, if there is something, and the two columns side by side below it. */
function columnsAt(above: Part[], columns: [Part[], Part[]], size: number) {
  const top = stack(above, { ...bodyBox, h: bodyBox.h / 2 }, size, false);
  const down = above.length ? Math.min(top.height + 8, bodyBox.h - 60) : 0;
  const below = (parts: Part[], box: Box) => stack(parts, { ...box, y: box.y + down, h: box.h - down }, size);
  const left = below(columns[0], columnBoxes[0]), right = below(columns[1], columnBoxes[1]);
  return { above: top.placed, columns: [left.placed, right.placed], fits: top.fits && left.fits && right.fits };
}

/** A few plain words below the title of the first slide, as on a cover. */
function subtitleOf(parts: Part[]): Paragraph[] | null {
  const [only, ...more] = parts;
  if (!only) return [];
  if (more.length || only.kind !== "text" || only.paragraphs.some(({ indent, runs }) => indent > 0 || runs.some(({ fixed }) => fixed))) return null;
  return textHeight(only.paragraphs, subtitleBox.w, sizes.subtitle[0]) <= subtitleBox.h ? only.paragraphs : null;
}

/** What the slides of one file share. `addPicture` keeps the bytes and gives the target of their part. */
type Shared = { sources: Sources; pictures: ReadonlyMap<number, Picture>; addPicture: (bytes: Uint8Array) => string };

function slideOf({ slide: { blocks, columns }, tokens }: ReadSlide, number: number, names: Relations, { sources, pictures, addPicture }: Shared): { xml: string; layout: LayoutName; full: boolean } {
  const titleAt = blocks.findIndex(({ kind }) => kind === "heading"), heading = tokens[titleAt];
  const title = heading && "tokens" in heading ? runsOf(heading.tokens ?? [], sources) : [];
  /** What stands on the slide from one block up to another, without the title. */
  const between = (from: number, to: number): Part[] => {
    const wanted = blocks.flatMap((block, index) => (index >= from && index < to && index !== titleAt ? [{ block, token: tokens[index] }] : [])).flatMap(({ block, token }) => (token ? [{ block, token }] : []));
    return partsOf(wanted.map(({ token }) => token), sources, wanted.map(({ block }) => block), pictures);
  };
  const shapes: string[] = [];
  let full = false;
  const addTitle = (holder: string, box: Box, choices: readonly [number, ...number[]]): void => {
    // A title begins without the room that other paragraphs have before them.
    const bold = title.map((run) => ({ ...run, bold: true }));
    const { size, fits } = fit(choices, (tried) => ({ fits: textHeight([{ runs: bold, level: 0, indent: 0 }], box.w, tried) - spaceBefore <= box.h }));
    full ||= !fits;
    shapes.push(shape({ id: 2, name: "Title", holder, body: `<a:bodyPr>${autofit}${plainXml(title, { size, usual: choices[0] }, names)}` }));
  };
  /** `holder` is its place in the layout. What has none stands on its own. `usual` is the box that the layout gives it. */
  const add = (placed: Placed, size: number, holder = "", usual?: Box): void => {
    const id = shapes.length + 2, { part, box } = placed;
    if (part.kind === "table") shapes.push(tableXml(part.rows, placed, tableSize(size), names, id, holder));
    else if (part.kind === "picture") shapes.push(pictureXml(box, names.add("image", addPicture(part.bytes)), id, holder));
    else shapes.push(shape({ id, name: `Content ${id - 2}`, holder, box: box === usual ? undefined : box, body: `<a:bodyPr wrap="square">${autofit}${paragraphsXml(part.paragraphs, { size, usual: holder ? sizes.body[0] : undefined }, names)}` }));
  };
  const finished = (layout: LayoutName) => ({ layout, full, xml: slideXml(shapes.join("")) });

  const [left, right] = columns?.map(([block]) => (block ? blocks.indexOf(block) : -1)) ?? [];
  const inColumns = left !== undefined && right !== undefined ? [between(left, right), between(right, blocks.length)] as [Part[], Part[]] : null;
  const rest = between(0, inColumns && left !== undefined ? left : blocks.length);

  const subtitle = number === 1 && title.length && !inColumns ? subtitleOf(rest) : null;
  if (subtitle) {
    addTitle('<p:ph type="ctrTitle"/>', firstTitleBox, sizes.firstTitle);
    const size = sizes.subtitle[0];
    if (subtitle.length) shapes.push(shape({ id: 3, name: "Subtitle", holder: '<p:ph type="subTitle" idx="1"/>', body: `<a:bodyPr>${autofit}${subtitle.map(({ runs }) => plainXml(runs, { size, usual: size }, names)).join("")}` }));
    return finished("first");
  }

  addTitle('<p:ph type="title"/>', titleBox, sizes.title);
  let layout: LayoutName;
  if (inColumns) {
    layout = "columns";
    const fitted = fit(sizes.body, (size) => columnsAt(rest, inColumns, size));
    for (const placed of fitted.above) add(placed, fitted.size);
    fitted.columns.forEach((column, index) => column.forEach((placed, at) => add(placed, fitted.size, at === 0 ? `<p:ph sz="half" idx="${index + 1}"/>` : "")));
    full ||= !fitted.fits;
  } else {
    const fitted = fit(sizes.body, (size) => stack(rest, bodyBox, size));
    const onlyText = rest.length === 1 && rest[0]?.kind === "text";
    layout = rest.length === 0 ? "title" : onlyText ? "content" : "object";
    const text = fitted.placed.find(({ part }) => part.kind === "text"), other = fitted.placed.find(({ part }) => part.kind !== "text");
    for (const placed of fitted.placed) add(placed, fitted.size, onlyText ? '<p:ph idx="1"/>' : placed === text ? '<p:ph type="body" sz="half" idx="13"/>' : placed === other ? '<p:ph sz="half" idx="14"/>' : "", onlyText ? bodyBox : undefined);
    full ||= !fitted.fits;
  }
  shapes.push(slideNumber(shapes.length + 2, number));
  return finished(layout);
}

/** Notes hold text only, so a table becomes its rows. */
const notesOf = (parts: Part[]): Paragraph[] => parts.flatMap((part) => {
  if (part.kind === "text") return part.paragraphs;
  return part.kind === "table" ? part.rows.map((cells) => ({ level: 0, indent: 0, runs: cells.flatMap(({ runs }, index) => (index ? [{ text: " | " }, ...runs] : runs)) })) : [];
});

/** The drawn diagrams by the place of their block. Those in the notes stay text, so nobody draws them. */
function drawnIn(slides: readonly ReadSlide[], pictures: Uint8Array[]): Map<number, Picture> {
  const drawn = new Map<number, Picture>();
  if (pictures.length === 0) return drawn;
  slides.flatMap(({ slide }) => slide.blocks).filter(({ language }) => language === "mermaid").forEach(({ from }, index) => {
    const bytes = pictures[index], size = bytes && pictureOf(bytes);
    if (size) drawn.set(from, { bytes, width: size.width / drawnAt, height: size.height / drawnAt });
  });
  return drawn;
}

const counted = (count: number, one: string, many: string): string[] => (count ? [count === 1 ? `1 ${one} is shown as its source.` : `${count} ${many} are shown as their source.`] : []);

export const presentation: Writer = async ({ title, content, pictures, today }) => {
  const files: Record<string, string> = {}, media: { name: string; bytes: Uint8Array }[] = [], notes: number[] = [], full: string[] = [];
  const sources: Sources = { diagrams: 0, formulas: 0, html: 0 };
  const addPicture = (bytes: Uint8Array): string => {
    const name = `image${media.length + 1}.png`;
    media.push({ name: `ppt/media/${name}`, bytes });
    return `../media/${name}`;
  };
  const slides = [...readSlides(content)];
  const shared: Shared = { sources, pictures: drawnIn(slides, pictures), addPicture };
  const reader = markdownReader({ image: () => "" }), work = new Work();
  let number = 0;
  for (const read of slides) {
    number++;
    const names = new Relations(), { xml, layout, full: tooFull } = slideOf(read, number, names, shared);
    names.add("slideLayout", `../slideLayouts/${layoutFile(layout)}`);
    if (tooFull) full.push(`Slide ${number} is too full.`);
    if (read.slide.notes) {
      notes.push(number);
      names.add("notesSlide", `../notesSlides/notesSlide${number}.xml`);
      const own = new Relations(), spoken = notesOf(partsOf(reader.lexer(read.slide.notes, work), sources));
      files[`ppt/notesSlides/notesSlide${number}.xml`] = notesXml(paragraphsXml(spoken, { size: notesSize, usual: notesSize }, own));
      own.add("notesMaster", "../notesMasters/notesMaster1.xml");
      own.add("slide", `../slides/slide${number}.xml`);
      files[`ppt/notesSlides/_rels/notesSlide${number}.xml.rels`] = own.xml();
    }
    files[`ppt/slides/slide${number}.xml`] = xml;
    files[`ppt/slides/_rels/slide${number}.xml.rels`] = names.xml();
  }
  const parts = Object.entries({ ...fixedParts({ slides: number, notes, title, today }), ...files }).map(([name, xml]) => ({ name, bytes: Buffer.from(xml) }));
  return {
    name: fileName(title, "pptx"),
    mediaType: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    bytes: await packContainer([...parts, ...media]),
    lost: [...counted(sources.diagrams, "diagram", "diagrams"), ...counted(sources.formulas, "formula", "formulas"), ...counted(sources.html, "piece of HTML", "pieces of HTML"), ...full],
  };
};
