import styles from "./web-page.css?inline";

/** Programs that open the file run and load nothing that stands in it, whatever its text turns into there. */
const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

function named(tag: string, attributes: Record<string, string>, text = ""): HTMLElement {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.textContent = text;
  return element;
}

/** A document that was drawn here as one file that needs nothing else: its styles stand inside, and formulas are MathML, which browsers draw without a font of ours. */
export function webPageOf(drawn: HTMLElement, title: string): ArrayBuffer {
  const page = drawn.cloneNode(true) as HTMLElement;
  // The library draws each formula twice, once for the eye with its own fonts and once as MathML.
  for (const formula of page.querySelectorAll(".katex")) { const math = formula.querySelector("math"); if (math) formula.replaceWith(math); }
  // HTML knows these two kinds by their names.
  for (const element of page.querySelectorAll("math, svg")) for (const name of ["xmlns", "xmlns:xlink"]) element.removeAttribute(name);
  const whole = document.implementation.createHTMLDocument(title);
  whole.head.prepend(
    named("meta", { charset: "utf-8" }), named("meta", { "http-equiv": "Content-Security-Policy", content: policy }),
    named("meta", { name: "viewport", content: "width=device-width, initial-scale=1" }), named("meta", { name: "referrer", content: "no-referrer" }),
  );
  whole.head.append(named("style", {}, styles));
  whole.body.append(whole.importNode(page, true));
  return new TextEncoder().encode(`<!doctype html>\n${whole.documentElement.outerHTML}\n`).buffer;
}
