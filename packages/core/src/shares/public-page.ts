import { escapeHtml, markdownReader, safeLink, simpleTagsOnly, Work } from "@newharness/documents";
import type { SharedCopy } from "@newharness/protocol";

/** The page that somebody without an account sees of a copy. It is fixed HTML without script. The server has no sanitiser, so nothing raw of a text is ever passed on. */

export const styleName = "page.css";
export const style = `:root{color-scheme:light;font:16px/1.6 system-ui,sans-serif;color:#1d2430;background:#fff}
body{max-width:46rem;margin:0 auto;padding:1.5rem 1rem 4rem;overflow-wrap:anywhere}
h1{font-size:1.5rem;line-height:1.3;margin:0 0 .5rem}
.note{padding:.7rem .9rem;border:1px solid #d5a63a;border-radius:.5rem;background:#fff8e6}
article,section{margin-top:2rem}
article>header{display:flex;gap:.75rem;align-items:baseline}
time,.quiet{color:#59616e;font-size:.875rem}
.person{padding:.7rem .9rem;border-radius:.5rem;background:#f1f3f6;white-space:pre-wrap}
pre{overflow:auto;padding:.8rem;border-radius:.5rem;background:#f1f3f6}
code,pre,.nh-math,.nh-math-block{font-family:ui-monospace,monospace;font-size:.875em}
.nh-plain{white-space:pre-wrap}
table{display:block;overflow-x:auto;border-collapse:collapse}
th,td{padding:.35rem .6rem;border:1px solid #d3d8e0}
blockquote{margin-inline:0;padding-inline-start:1rem;border-inline-start:3px solid #d3d8e0}
a{color:#1b57b3}
iframe{display:block;box-sizing:border-box;width:100%;height:70vh;border:1px solid #d3d8e0;border-radius:.5rem}
`;

const reader = markdownReader({
  // A picture would have to be fetched from somewhere, which tells that place who reads the page.
  image: (address, description) => {
    const link = safeLink(address);
    const label = escapeHtml(description.trim() || link || "Picture");
    return link ? `<a href="${escapeHtml(link)}">${label}</a>` : label;
  },
  html: simpleTagsOnly,
});
const document = (title: string, body: string): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>${escapeHtml(title)}</title><link rel="stylesheet" href="/s/${styleName}"></head><body>${body}</body></html>\n`;
const when = (at: string): string => `<time datetime="${escapeHtml(at)}">${escapeHtml(at.slice(0, 16).replace("T", " "))} UTC</time>`;

/** `itemAddress`: where the frame of an item is asked for. */
export function sharedPage(copy: SharedCopy, itemAddress: (index: number) => string): string {
  const title = copy.title || "Untitled";
  // The messages belong together, so a long chat does not get the limits of the reader anew with each of them.
  const work = new Work();
  const messages = copy.messages.map(({ role, text, at, leftOut }) => `<article><header><strong dir="auto">${role === "user" ? escapeHtml(copy.by) : "Assistant"}</strong>${when(at)}</header>${
    role === "user" ? `<p class="person" dir="auto">${escapeHtml(text)}</p>` : `<div dir="auto">${reader.parser(reader.lexer(text, work))}</div>`
  }${leftOut.map((what) => `<p class="quiet">${escapeHtml(what)}</p>`).join("")}</article>`);
  const items = copy.items.map((item, index) => {
    const name = escapeHtml(item.title || "Untitled");
    return `<section>${copy.kind === "chat" ? `<h2 dir="auto">${name}</h2>` : ""}<iframe title="${name}" sandbox="allow-scripts" referrerpolicy="no-referrer" loading="lazy" src="${escapeHtml(itemAddress(index))}"></iframe></section>`;
  });
  return document(title, `<main><h1 dir="auto">${escapeHtml(title)}</h1><p class="note">Shared by <bdi>${escapeHtml(copy.by)}</bdi>. Made with an assistant; nobody checked it. Never type a password here.</p>${messages.join("")}${items.join("")}</main>`);
}

/** One answer for everything there is nothing to see of, so that nobody learns which addresses there were. */
export const nothingPage = document("Nothing here", "<main><h1>There is nothing at this address</h1></main>");
export const tooManyPage = document("Too many requests", "<main><h1>Too many requests</h1><p>Try again in a minute.</p></main>");
