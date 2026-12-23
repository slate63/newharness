import { type Box, bodyBox, columnBoxes, firstTitleBox, sizeOf, sizes, slideSize, spaceBefore, step, subtitleBox, titleBox } from "./presentation-fit.ts";

/** The parts of a presentation that are the same in every file: the theme, the master with its five layouts, and the master for the notes. */

// Signs that XML does not allow, even written as a number. A half of a pair is among them.
const forbidden = /[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu;
const escapes: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
export const escapeXml = (text: string): string => text.replace(forbidden, "").replace(/[&<>"]/g, (sign) => escapes[sign] ?? sign);

const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const office = "http://schemas.openxmlformats.org/officeDocument/2006";
const packages = "http://schemas.openxmlformats.org/package/2006";
const drawing = "http://schemas.openxmlformats.org/drawingml/2006/main";
const spaces = `xmlns:a="${drawing}" xmlns:r="${office}/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;

/** From points to the unit of the file. */
export const units = (points: number): number => Math.round(points * 12_700);
export const place = (tag: "a:xfrm" | "p:xfrm", { x, y, w, h }: Box): string => `<${tag}><a:off x="${units(x)}" y="${units(y)}"/><a:ext cx="${units(w)}" cy="${units(h)}"/></${tag}>`;

/** One shape with text. `holder` names its place in the layout, where it stands without a `box`. */
export function shape({ id, name, holder, box, body }: { id: number; name: string; holder: string; box?: Box | undefined; body: string }): string {
  const kind = holder ? '<p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr>' : '<p:cNvSpPr txBox="1"/>';
  const outline = holder ? "" : '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/>';
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/>${kind}<p:nvPr>${holder}</p:nvPr></p:nvSpPr><p:spPr>${box ? place("a:xfrm", box) : ""}${outline}</p:spPr><p:txBody>${body}</p:txBody></p:sp>`;
}
const tree = (shapes: string): string => `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${shapes}</p:spTree>`;
const sameColours = "<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>";
/** The picture of the slide above its notes. */
const slidePicture = (attributes: string, look: string): string => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"${attributes}/></p:nvPr></p:nvSpPr>${look}</p:sp>`;

export const slideXml = (shapes: string): string => `${head}<p:sld ${spaces}><p:cSld>${tree(shapes)}</p:cSld>${sameColours}</p:sld>`;
export const notesXml = (text: string): string => `${head}<p:notes ${spaces}><p:cSld>${tree(slidePicture("", "<p:spPr/>") + shape({ id: 3, name: "Notes", holder: '<p:ph type="body" idx="1"/>', body: `<a:bodyPr/><a:lstStyle/>${text}` }))}</p:cSld>${sameColours}</p:notes>`;

const numberField = (number: number | string): string => `<a:p><a:fld id="{5B1D2F0E-6C3A-4E57-9A41-0D7C2B8E6F13}" type="slidenum"><a:rPr/><a:t>${number}</a:t></a:fld></a:p>`;
export const slideNumber = (id: number, number: number | string): string => shape({ id, name: "Slide number", holder: '<p:ph type="sldNum" sz="quarter" idx="12"/>', body: `<a:bodyPr/><a:lstStyle/>${numberField(number)}` });

export type LayoutName = "first" | "content" | "columns" | "object" | "title";
const example = (text: string): string => `<a:p><a:r><a:rPr/><a:t>${text}</a:t></a:r></a:p>`;
const plain = "<a:bodyPr/><a:lstStyle/>";
const coloured = (name: string): string => `<a:solidFill><a:schemeClr val="${name}"/></a:solidFill>`;
const centred = (size: number, colour: string): string => `<a:lstStyle><a:lvl1pPr marL="0" indent="0" algn="ctr"><a:buNone/><a:defRPr sz="${size * 100}">${coloured(colour)}</a:defRPr></a:lvl1pPr></a:lstStyle>`;
const titleShape = shape({ id: 2, name: "Title", holder: '<p:ph type="title"/>', body: `${plain}${example("Title")}` });
const content = (id: number, holder: string, box?: Box): string => shape({ id, name: `Content ${id - 2}`, holder, box, body: `${plain}${example("Text")}` });
const upper: Box = { ...bodyBox, h: 120 }, lower: Box = { ...bodyBox, y: bodyBox.y + 128, h: bodyBox.h - 128 };
/** In the order of their files. `type` is what the format calls such a layout. */
const layouts: Record<LayoutName, { name: string; type: string; shapes: string }> = {
  first: { name: "Title slide", type: "title", shapes:
    shape({ id: 2, name: "Title", holder: '<p:ph type="ctrTitle"/>', box: firstTitleBox, body: `<a:bodyPr anchor="b"/>${centred(sizes.firstTitle[0], "tx1")}${example("Title")}` })
    + shape({ id: 3, name: "Subtitle", holder: '<p:ph type="subTitle" idx="1"/>', box: subtitleBox, body: `<a:bodyPr/>${centred(sizes.subtitle[0], "tx2")}${example("Subtitle")}` }) },
  content: { name: "Title and content", type: "obj", shapes: titleShape + content(3, '<p:ph idx="1"/>') + slideNumber(4, "‹#›") },
  columns: { name: "Two columns", type: "twoObj", shapes: titleShape + content(3, '<p:ph sz="half" idx="1"/>', columnBoxes[0]) + content(4, '<p:ph sz="half" idx="2"/>', columnBoxes[1]) + slideNumber(5, "‹#›") },
  object: { name: "Title and table or picture", type: "txOverObj", shapes: titleShape + content(3, '<p:ph type="body" sz="half" idx="13"/>', upper) + content(4, '<p:ph sz="half" idx="14"/>', lower) + slideNumber(5, "‹#›") },
  title: { name: "Title only", type: "titleOnly", shapes: titleShape + slideNumber(3, "‹#›") },
};
const layoutNames = Object.keys(layouts) as LayoutName[];
export const layoutFile = (name: LayoutName): string => `slideLayout${layoutNames.indexOf(name) + 1}.xml`;

const nineLevels = (look: (level: number) => string): string => Array.from({ length: 9 }, (_, level) => `<a:lvl${level + 1}pPr ${look(level)}</a:lvl${level + 1}pPr>`).join("");
const typeOf = (size: number, fonts: "mn" | "mj", more = ""): string => `<a:defRPr sz="${size * 100}"${more}>${coloured("tx1")}<a:latin typeface="+${fonts}-lt"/><a:ea typeface="+${fonts}-ea"/><a:cs typeface="+${fonts}-cs"/></a:defRPr>`;
const bodyStyle = nineLevels((level) => `marL="${units(step * (level + 1))}" indent="${units(-step)}" algn="l"><a:spcBef><a:spcPts val="${spaceBefore * 100}"/></a:spcBef><a:buFont typeface="Arial"/><a:buChar char="•"/>${typeOf(sizeOf(sizes.body[0], level), "mn")}`);
const otherStyle = (size: number): string => nineLevels((level) => `marL="${units(step * level)}" algn="l">${typeOf(size, "mn")}`);
const colourMap = '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';
const background = `<p:bg><p:bgPr>${coloured("bg1")}<a:effectLst/></p:bgPr></p:bg>`;
const firstLayoutId = 2_147_483_649;

const master = `${head}<p:sldMaster ${spaces}><p:cSld>${background}${tree(
  shape({ id: 2, name: "Title", holder: '<p:ph type="title"/>', box: titleBox, body: `<a:bodyPr anchor="b"><a:normAutofit/></a:bodyPr><a:lstStyle/>${example("Title")}` })
  + shape({ id: 3, name: "Text", holder: '<p:ph type="body" idx="1"/>', box: bodyBox, body: `<a:bodyPr><a:normAutofit/></a:bodyPr><a:lstStyle/>${example("Text")}` })
  + shape({ id: 4, name: "Slide number", holder: '<p:ph type="sldNum" sz="quarter" idx="4"/>', box: { x: 810, y: 502, w: 100, h: 24 }, body: `<a:bodyPr anchor="ctr"/><a:lstStyle><a:lvl1pPr algn="r"><a:defRPr sz="1200">${coloured("tx2")}</a:defRPr></a:lvl1pPr></a:lstStyle>${numberField("‹#›")}` }),
)}</p:cSld>${colourMap}<p:sldLayoutIdLst>${layoutNames.map((_, index) => `<p:sldLayoutId id="${firstLayoutId + index}" r:id="rId${index + 1}"/>`).join("")}</p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:buNone/>${typeOf(sizes.title[0], "mj", ' b="1"')}</a:lvl1pPr></p:titleStyle><p:bodyStyle>${bodyStyle}</p:bodyStyle><p:otherStyle>${otherStyle(18)}</p:otherStyle></p:txStyles></p:sldMaster>`;

/** Not below the smallest size of a slide, so that notes have one size. */
export const notesSize = 14;
const notesMaster = `${head}<p:notesMaster ${spaces}><p:cSld>${background}${tree(
  slidePicture(' idx="2"', `<p:spPr>${place("a:xfrm", { x: 54, y: 60, w: 432, h: 243 })}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/><a:ln w="9525">${coloured("tx2")}</a:ln></p:spPr>`)
  + shape({ id: 3, name: "Notes", holder: '<p:ph type="body" sz="quarter" idx="3"/>', box: { x: 54, y: 330, w: 432, h: 330 }, body: `${plain}${example("Notes")}` }),
)}</p:cSld>${colourMap}<p:notesStyle>${otherStyle(notesSize)}</p:notesStyle></p:notesMaster>`;

const themeColours = { dk1: "1B1F24", lt1: "FFFFFF", dk2: "4A5560", lt2: "EEF2F5", accent1: "1F5F8B", accent2: "2E7D5B", accent3: "8A5A9E", accent4: "B0752A", accent5: "3E7C8C", accent6: "A3475B", hlink: "1F5F8B", folHlink: "6B4E8A" };
const fonts = (name: string): string => `<a:${name}><a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/></a:${name}>`;
const threeFills = coloured("phClr").repeat(3);
const theme = `${head}<a:theme xmlns:a="${drawing}" name="Plain"><a:themeElements><a:clrScheme name="Plain">${Object.entries(themeColours).map(([name, value]) => `<a:${name}><a:srgbClr val="${value}"/></a:${name}>`).join("")}</a:clrScheme><a:fontScheme name="Plain">${fonts("majorFont")}${fonts("minorFont")}</a:fontScheme><a:fmtScheme name="Plain"><a:fillStyleLst>${threeFills}</a:fillStyleLst><a:lnStyleLst>${[6350, 12_700, 19_050].map((width) => `<a:ln w="${width}">${coloured("phClr")}</a:ln>`).join("")}</a:lnStyleLst><a:effectStyleLst>${"<a:effectStyle><a:effectLst/></a:effectStyle>".repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${threeFills}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

/** What one part names, numbered from rId1 on. */
export class Relations {
  readonly #ids = new Map<string, { id: string; xml: string }>();
  /** Gives its id. The same target has the same one. */
  add(type: string, target: string, outside = false): string {
    const key = `${type} ${target}`, id = this.#ids.get(key)?.id ?? `rId${this.#ids.size + 1}`;
    this.#ids.set(key, { id, xml: `<Relationship Id="${id}" Type="${type.includes(":") ? type : `${office}/relationships/${type}`}" Target="${escapeXml(target)}"${outside ? ' TargetMode="External"' : ""}/>` });
    return id;
  }
  xml(): string { return `${head}<Relationships xmlns="${packages}/relationships">${[...this.#ids.values()].map(({ xml }) => xml).join("")}</Relationships>`; }
}
const relations = (list: [type: string, target: string][]): string => {
  const names = new Relations();
  for (const [type, target] of list) names.add(type, target);
  return names.xml();
};

const kinds = "application/vnd.openxmlformats-officedocument.presentationml";
const themeType = "application/vnd.openxmlformats-officedocument.theme+xml";
/** Everything but the slides and their notes. `notes` names the slides that have some, from 1. */
export function fixedParts({ slides, notes, title, today }: { slides: number; notes: number[]; title: string; today: string }): Record<string, string> {
  const numbers = Array.from({ length: slides }, (_, index) => index + 1), withNotes = notes.length > 0;
  const slideIds = numbers.map((number) => `<p:sldId id="${255 + number}" r:id="rId${number + 2}"/>`).join("");
  const files: Record<string, [xml: string, type: string]> = {
    "docProps/core.xml": [`${head}<cp:coreProperties xmlns:cp="${packages}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${escapeXml(title)}</dc:title><dcterms:created xsi:type="dcterms:W3CDTF">${today}T00:00:00Z</dcterms:created></cp:coreProperties>`, "application/vnd.openxmlformats-package.core-properties+xml"],
    "ppt/presentation.xml": [`${head}<p:presentation ${spaces}><p:sldMasterIdLst><p:sldMasterId id="${firstLayoutId - 1}" r:id="rId1"/></p:sldMasterIdLst>${withNotes ? `<p:notesMasterIdLst><p:notesMasterId r:id="rId${slides + 3}"/></p:notesMasterIdLst>` : ""}${slides ? `<p:sldIdLst>${slideIds}</p:sldIdLst>` : ""}<p:sldSz cx="${units(slideSize.w)}" cy="${units(slideSize.h)}"/><p:notesSz cx="6858000" cy="9144000"/><p:defaultTextStyle>${otherStyle(18)}</p:defaultTextStyle></p:presentation>`, `${kinds}.presentation.main+xml`],
    "ppt/theme/theme1.xml": [theme, themeType],
    "ppt/slideMasters/slideMaster1.xml": [master, `${kinds}.slideMaster+xml`],
  };
  const named: Record<string, string> = {
    "_rels/.rels": relations([["officeDocument", "ppt/presentation.xml"], [`${packages}/relationships/metadata/core-properties`, "docProps/core.xml"]]),
    "ppt/_rels/presentation.xml.rels": relations([["slideMaster", "slideMasters/slideMaster1.xml"], ["theme", "theme/theme1.xml"], ...numbers.map((number): [string, string] => ["slide", `slides/slide${number}.xml`]), ...(withNotes ? [["notesMaster", "notesMasters/notesMaster1.xml"] as [string, string]] : [])]),
    "ppt/slideMasters/_rels/slideMaster1.xml.rels": relations([...layoutNames.map((name): [string, string] => ["slideLayout", `../slideLayouts/${layoutFile(name)}`]), ["theme", "../theme/theme1.xml"]]),
  };
  for (const name of layoutNames) {
    const { type, name: shown, shapes } = layouts[name];
    files[`ppt/slideLayouts/${layoutFile(name)}`] = [`${head}<p:sldLayout ${spaces} type="${type}" preserve="1"><p:cSld name="${shown}">${tree(shapes)}</p:cSld>${sameColours}</p:sldLayout>`, `${kinds}.slideLayout+xml`];
    named[`ppt/slideLayouts/_rels/${layoutFile(name)}.rels`] = relations([["slideMaster", "../slideMasters/slideMaster1.xml"]]);
  }
  if (withNotes) {
    files["ppt/theme/theme2.xml"] = [theme, themeType];
    files["ppt/notesMasters/notesMaster1.xml"] = [notesMaster, `${kinds}.notesMaster+xml`];
    named["ppt/notesMasters/_rels/notesMaster1.xml.rels"] = relations([["theme", "../theme/theme2.xml"]]);
  }
  const types = [...Object.entries(files).map(([name, [, type]]) => [name, type]), ...numbers.map((number) => [`ppt/slides/slide${number}.xml`, `${kinds}.slide+xml`]), ...notes.map((number) => [`ppt/notesSlides/notesSlide${number}.xml`, `${kinds}.notesSlide+xml`])];
  return {
    "[Content_Types].xml": `${head}<Types xmlns="${packages}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>${types.map(([name, type]) => `<Override PartName="/${name}" ContentType="${type}"/>`).join("")}</Types>`,
    ...named,
    ...Object.fromEntries(Object.entries(files).map(([name, [xml]]) => [name, xml])),
  };
}
