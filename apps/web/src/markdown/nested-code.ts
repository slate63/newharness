import { Colouring } from "../code/colouring.ts";
import { coloured } from "../code/pieces.ts";

/** One piece of code inside a list or a quote, which React does not make. It keeps its colours when the text around it is drawn anew. */
export class NestedCode {
  #element: HTMLElement | null = null;
  #text = "";
  #language = "";
  #growing = false;
  readonly #colouring = new Colouring(() => {
    this.#draw();
    this.want(this.#growing);
  });

  /** Takes the element that shows the code from now on, and fills it with the colours known so far. */
  show(element: HTMLElement): void {
    this.#element = element;
    this.#text = element.textContent;
    this.#language = /^language-(.+)$/.exec(element.className)?.[1]?.toLowerCase() ?? "";
    this.#draw();
  }
  want(growing: boolean): void {
    this.#growing = growing;
    this.#colouring.want(this.#written(), this.#language, growing);
  }
  stop(): void { this.#colouring.stop(); }

  /** The line end behind the last line is always there, also while that line is growing. */
  #written(): string { return this.#text.replace(/\n$/, ""); }
  #draw(): void {
    const marks = this.#colouring.marks(this.#written(), this.#language);
    if (!marks.length) return;
    this.#element?.replaceChildren(...coloured(this.#text, marks).map((piece) => {
      if (typeof piece === "string") return piece;
      const span = document.createElement("span");
      span.className = `code-${piece.kind}`;
      span.textContent = piece.text;
      return span;
    }));
  }
}
