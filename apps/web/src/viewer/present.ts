import { strings } from "../strings.ts";
import { make } from "./draw.ts";
import { whereTo } from "./item.ts";
import { notes } from "./slides.ts";

/** Shows one slide after the other in a tab of its own. It asks nobody for anything, so it goes on without a connection. */
export function present(target: HTMLElement): void {
  const slides = [...target.querySelectorAll<HTMLElement>(".slide")];
  if (slides.length === 0) return;
  // Nobody is here who could ask about an address, as the page around the frame does.
  for (const link of target.querySelectorAll("a")) for (const name of ["href", "target", "title"]) link.removeAttribute(name);
  for (const slide of slides) if (!slide.querySelector(":scope > .slide-notes")) slide.append(notes(strings.items.slides.noNotes));
  const number = make("p", "present-number");
  number.setAttribute("role", "status");
  target.classList.add("present");
  target.append(number);

  let at = 0;
  const show = (to: number): void => {
    at = to;
    for (const [index, slide] of slides.entries()) slide.hidden = index !== at;
    number.textContent = strings.items.slides.number(at + 1, slides.length);
    // The slide has a size only now, or another one than before.
    dispatchEvent(new Event("resize"));
  };
  /** Something that a slide opens and closes, or notes that are read, keep the key and the tap for themselves. */
  const isUsed = (event: Event, by: string): boolean => event.target instanceof Element && event.target.closest(by) !== null;
  addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key.toLowerCase() === "n") {
      target.classList.toggle("present-notes");
      return show(at);
    }
    const to = whereTo(event.key, at, slides.length);
    if (to === null || (event.key === " " && isUsed(event, "summary"))) return;
    event.preventDefault();
    show(to);
  });
  addEventListener("click", (event) => {
    if (isUsed(event, "summary, .slide-notes") || getSelection()?.isCollapsed === false) return;
    const to = whereTo(event.clientX < innerWidth / 2 ? "ArrowLeft" : "ArrowRight", at, slides.length);
    if (to !== null) show(to);
  });
  show(0);
}
