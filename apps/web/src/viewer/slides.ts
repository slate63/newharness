import { type Slide, splitSlides, Work } from "@newharness/documents";
import { strings } from "../strings.ts";
import { drawBlocks, finish, make } from "./draw.ts";
import type { ViewerItem } from "./item.ts";
import { keepPlaces } from "./marking.ts";

const words = strings.items.slides;
/** A short text can begin very many slides. */
const mostSlides = 500;
/** How far the type gets smaller on a slide that holds too much. After that it scrolls. */
const smallest = 0.5, step = 0.05;

async function drawSlide(text: string, slide: Slide, number: number, count: number, dark: boolean, work: Work): Promise<HTMLElement> {
  const drawn = await drawBlocks(text.slice(slide.from, slide.end), dark, work);
  const { blocks, columns } = slide;
  keepPlaces(drawn, blocks);
  const body = make("div", "markdown slide-body");
  if (columns) {
    const [left, right] = columns.map((column) => column.length) as [number, number], first = blocks.length - left - right;
    body.append(...drawn.slice(0, first), make("div", "slide-columns", make("div", "", ...drawn.slice(first, first + left)), make("div", "", ...drawn.slice(first + left))));
  } else body.append(...drawn);
  // A heading with at most a line below it begins a talk or a part of it.
  if (blocks.length <= 2 && blocks[0]?.level === 1 && blocks.slice(1).every(({ kind }) => kind === "paragraph")) body.classList.add("slide-cover");
  const mark = make("span", "slide-number", String(number));
  mark.setAttribute("aria-hidden", "true");
  const section = make("section", "slide", make("div", "slide-box", body, mark));
  section.setAttribute("aria-label", words.slide(number, count));
  if (slide.notes) section.append(notes(slide.notes));
  return section;
}

/** What the speaker says, as it was written. */
export const notes = (text: string): HTMLElement => make("div", "slide-notes", make("strong", "", words.notes), make("p", "", text));

/** All slides below each other, each with its notes. */
export async function slides({ content, dark }: ViewerItem): Promise<HTMLElement> {
  // The places of the slides count in this text, and the reader takes both line ends for one.
  const all = splitSlides(content), shown = all.slice(0, mostSlides), work = new Work();
  const page = make("article", "slides");
  for (const [index, slide] of shown.entries()) page.append(await drawSlide(content, slide, index + 1, shown.length, dark, work));
  if (all.length === 0) page.append(make("p", "slides-more", words.none));
  if (shown.length < all.length) page.append(make("p", "slides-more", words.more(shown.length, all.length)));
  return finish(page);
}

/** Makes the type smaller until everything is seen. A slide that is not shown has no size, and is left alone. */
function fit(body: HTMLElement): void {
  const isFull = (): boolean => body.scrollHeight > body.clientHeight + 1;
  body.classList.remove("slide-full");
  body.removeAttribute("tabindex");
  for (let size = 1; ; size -= step) {
    body.style.setProperty("--fit", size.toFixed(2));
    if (!isFull()) return;
    if (size <= smallest) break;
  }
  body.classList.add("slide-full");
  body.tabIndex = 0;
}

export function fitNow(page: ParentNode): void {
  for (const body of page.querySelectorAll<HTMLElement>(".slide:not([hidden]) .slide-body")) fit(body);
}

/** The same, and again whenever the size changes. */
export function fitSlides(page: ParentNode): void {
  const all = (): void => fitNow(page);
  all();
  // Letters of formulas have other widths once their font is there, and in another width words can break elsewhere.
  void document.fonts.ready.then(all);
  addEventListener("resize", all);
}
