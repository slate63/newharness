import hljs from "highlight.js/lib/common";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import nginx from "highlight.js/lib/languages/nginx";
import powershell from "highlight.js/lib/languages/powershell";

hljs.registerLanguage("dockerfile", dockerfile);
hljs.registerLanguage("nginx", nginx);
hljs.registerLanguage("powershell", powershell);

/** One coloured part of a text, by its places in it. */
export type Mark = { from: number; to: number; kind: "keyword" | "string" | "number" | "name" | "tag" | "comment" };

const mostCharacters = 100_000;
const mostMarks = 20_000;

/** What the library calls a part, by the first word of its name. A name that is not here keeps the colour around it. */
const kinds = new Map<string, Mark["kind"] | "plain">([
  ["keyword", "keyword"], ["operator", "keyword"],
  ["string", "string"], ["regexp", "string"], ["char", "string"], ["code", "string"], ["link", "string"], ["addition", "string"],
  ["number", "number"], ["literal", "number"], ["symbol", "number"], ["bullet", "number"],
  ["title", "name"], ["attr", "name"], ["attribute", "name"], ["property", "name"], ["built_in", "name"], ["type", "name"], ["variable", "name"], ["template-variable", "name"],
  ["selector-attr", "name"], ["selector-class", "name"], ["selector-id", "name"], ["selector-pseudo", "name"],
  ["tag", "tag"], ["name", "tag"], ["selector-tag", "tag"], ["section", "tag"], ["meta", "tag"], ["deletion", "tag"],
  ["comment", "comment"], ["quote", "comment"],
  // What is worked out inside a string is code again.
  ["subst", "plain"],
]);
function kindOf(classes: string, around: Mark["kind"] | "plain"): Mark["kind"] | "plain" {
  // Another language inside this one, such as a style inside a page.
  if (classes.startsWith("language-")) return "plain";
  const [first = ""] = classes.replace(/^hljs-/, "").split(" ", 1);
  return kinds.get(first) ?? around;
}

const entities = new Map([["&amp;", "&"], ["&lt;", "<"], ["&gt;", ">"], ["&quot;", '"'], ["&#x27;", "'"]]);
const isFirstHalf = (unit: number): boolean => unit >= 0xd800 && unit <= 0xdbff;

const inPart = 2000;
let end = Infinity;
/**
 * The language, read in parts of a text one after the other, for places where nothing else can end a job. The library takes some hostile texts
 * many times as long when they are twice as long, and cannot be stopped within one search. So no search sees more than one part, and between
 * two parts the time is looked at. What a part leaves open, such as a comment, goes on in the next one, as it does for a language inside another.
 */
function readInParts(language: string): string {
  const found = hljs.getLanguage(language);
  const name = hljs.listLanguages().find((each) => hljs.getLanguage(each) === found) ?? language;
  const inParts = `${name} in parts`;
  if (!hljs.getLanguage(inParts)) {
    hljs.registerLanguage(inParts, () => ({
      contains: [
        // Ends with a line where there is one.
        { begin: new RegExp(`[\\s\\S]{0,${inPart - 1}}\\n|[\\s\\S]{1,${inPart}}`), subLanguage: name, "on:begin": (_match, response) => { if (performance.now() > end) response.ignoreMatch(); } },
        // Everything that is left when the time is over.
        { begin: /[\s\S]+/ },
      ],
    }));
  }
  return inParts;
}

/**
 * Where a text has which colour, in the order of the text and without one over another. The library answers with HTML, which is read here and
 * never put into a page. Nothing is coloured in a language that is not known, or when that HTML does not hold exactly the text.
 * After so many `characters` the rest stays plain, and with `milliseconds` also what is not reached in that time.
 */
export function marksOf(text: string, language: string, { characters = mostCharacters, milliseconds }: { characters?: number; milliseconds?: number } = {}): Mark[] {
  if (!hljs.getLanguage(language)) return [];
  let part = text.slice(0, characters);
  if (isFirstHalf(part.charCodeAt(part.length - 1))) part = part.slice(0, -1);
  if (milliseconds !== undefined) end = performance.now() + milliseconds;
  const html = hljs.highlight(part, { language: milliseconds === undefined ? language : readInParts(language), ignoreIllegals: true }).value;
  const marks: Mark[] = [];
  const around: (Mark["kind"] | "plain")[] = [];
  let kind: Mark["kind"] | "plain" = "plain";
  let at = 0;
  for (const [piece, classes] of html.matchAll(/<span class="([^"]*)">|<\/span>|&[a-z0-9#]+;|[^<&]+|[<&]/g)) {
    if (classes !== undefined) {
      around.push(kind);
      kind = kindOf(classes, kind);
    } else if (piece === "</span>") kind = around.pop() ?? "plain";
    else {
      const plain = entities.get(piece) ?? piece;
      if (!part.startsWith(plain, at)) return [];
      const from = at;
      at += plain.length;
      if (kind === "plain") continue;
      const last = marks.at(-1);
      if (last?.to === from && last.kind === kind) last.to = at;
      else marks.push({ from, to: at, kind });
    }
  }
  return at === part.length ? wholeCharacters(part, marks).slice(0, mostMarks) : [];
}

/** The library may end a part between the two halves of a character. Such a character belongs to what comes first, or to what follows when nothing else does. */
function wholeCharacters(text: string, marks: Mark[]): Mark[] {
  const between = (place: number): boolean => place > 0 && place < text.length && isFirstHalf(text.charCodeAt(place - 1)) && text.charCodeAt(place) >= 0xdc00 && text.charCodeAt(place) <= 0xdfff;
  let end = 0;
  const whole: Mark[] = [];
  for (const { from, to, kind } of marks) {
    const mark = { from: Math.max(end, between(from) ? from - 1 : from), to: between(to) ? to + 1 : to, kind };
    if (mark.to <= mark.from) continue;
    whole.push(mark);
    end = mark.to;
  }
  return whole;
}
