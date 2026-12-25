import { Transform } from "node:stream";
import { RewritingStream } from "parse5-html-rewriting-stream";

/**
 * Makes the addresses of a previewed page fit. A page asks for `/src/main.js`, but its files are answered below the preview's own address,
 * `/preview/<token>` (or `/preview/<token>/~<port>` for another port). Where scripts run none of this is a guard: what a page may reach is decided by the headers of the answer.
 * It only lets an honest page find its own files. Where none run, as in WebKit, no header stops a bare connection to another host, which a link opens by itself or when it is clicked. There what leads to one is taken out. All text is read as UTF-8.
 */

type Fit = (address: string) => string;
type Edit = { at: number; end: number; text: string };
/** The changes a text needs. `isFresh` says that nothing but blank space came before the text, `isNamed` that a script has named something of its own `location` before it. */
type Find = (text: string, isFresh: boolean, isNamed?: boolean) => Edit[];
type StartTag = Parameters<RewritingStream["emitStartTag"]>[0];
type Attribute = StartTag["attrs"][number];

/** The script of the app that stands first in every page of a preview. `at`: where the page stands, when that is not the address it was asked for. */
const ownScript = (at: string | undefined): string => `<script src="/panel-lib/preview.js"${at === undefined ? "" : ` data-at="${inAttribute(at)}"`}></script>`;
/** A script or style inside a page is held whole until it ends. One that is longer is passed on as it is. */
const longestHeld = 20 * 1024 * 1024;
/** How much of a stylesheet or script is kept back at the end of a chunk, so that nothing to change is cut in two. */
const keptBack = 256;
/** The most that waits for the end of one address or call. Longer ones are passed on as they are. */
const longestWaiting = 1024 * 1024;
const elsewhere = "http://preview.invalid";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** An address as a browser reads it: without the line ends and tabs inside it and the space before it. */
const tidy = (address: string): string => address.replace(/[\t\n\r]/g, "").trimStart();
const inAttribute = (text: string): string => text.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const inScriptTag = (value: unknown): string => JSON.stringify(value).replace(/</g, "\\u003c");

/** The path a browser makes of one with `..` and `.` steps. */
function flat(path: string): string {
  try {
    const url = new URL(path, elsewhere);
    return url.pathname + url.search + url.hash;
  } catch { return path; }
}

/**
 * Puts the prefix before an address that begins at the top of the site, with one `/`. Everything else stays as it was written: `a.js`, `#a`, `//x.org/a.js`, `data:`,
 * and what stands below the preview's address or among the app's own files already, so that nothing gets the prefix twice.
 */
function below(prefix: string): Fit {
  const top = /^\/[^/]+\/[^/]+/.exec(prefix)?.[0] ?? prefix;
  return (address) => {
    const text = tidy(address);
    if (!/^\/(?![/\\])/.test(text)) return address;
    const path = /[/\\]\.|%2e/i.test(text) ? flat(text) : text;
    if (path === top || path.startsWith(`${top}/`) || path.startsWith("/panel-lib/")) return address;
    return prefix + path;
  };
}

/** A text with its changes made, between two places of it. */
function applied(text: string, edits: Edit[], from = 0, to = text.length): string {
  let out = "";
  let at = from;
  for (const edit of edits) {
    out += text.slice(at, edit.at) + edit.text;
    at = edit.end;
  }
  return out + text.slice(at, to);
}

const cssAddress = /(url\(\s*["']?|@import\s+["'])(\/(?![/\\])[^"')\s]*)/gi;
/** In a stylesheet: `url(/…)` and `@import "/…"`. */
const inCss = (fit: Fit): Find => (text) => [...text.matchAll(cssAddress)].flatMap((found) => {
  const [all, lead = "", address = ""] = found;
  const next = fit(address);
  return next === address ? [] : [{ at: found.index + lead.length, end: found.index + all.length, text: next }];
});

/** Where a script may name something of its own `location`: in a declaration, or in a list of names. Reading it too often only leaves more of the script as it was. */
const ownName = /(?:\b(?:let|var|const)\s+|[,{([]\s*)location\s*(?:[,;)}\]]|=(?!=))/;
const moves = /(?<![\w$.#])(?:(?:window|self|globalThis|document)\s*\.\s*)?location\s*(?:\.\s*(reload|assign|replace)\s*\(|(\.\s*href\s*)?=(?![=>]))/g;
/**
 * In a script only what moves the page: `location.reload()`, `location.assign(`, `location.replace(`, `location.href =` and `location =` call the app's script instead,
 * because the page's address in the browser is not the one its files are answered at. Nothing else of a script is read, so a call inside a string or a comment changes too.
 * A bare `location =` is changed only where it cannot be the name of something the script declares (`const location = …`, a field of a class):
 * at the beginning, and after `=>` and `else` where the script has named nothing `location` before, as routers do. Elsewhere it stays, and the page then leaves for an address that answers nothing.
 */
const inScript: Find = (text, isFresh, isNamed = false) => {
  const named = isNamed ? 0 : text.search(ownName);
  return [...text.matchAll(moves)].flatMap((found) => {
    const [all, call, href] = found;
    if (!call && !href && all.startsWith("location")) {
      const from = Math.max(0, found.index - 200);
      const before = text.slice(from, found.index).trimEnd();
      const isFirst = before === "" && from === 0 && isFresh;
      const isOwn = named >= 0 && named < found.index;
      if (!isFirst && (isOwn || !/(?:=>|(?<![\w$.])else)$/.test(before))) return [];
    }
    return [{ at: found.index, end: found.index + all.length, text: call ? `__nhPreview.${call}(` : "__nhPreview.href =" }];
  });
};

/** Each address of a `srcset`. An address ends at blank space, and the commas at its end part it from the next. */
function inSet(value: string, fit: Fit): string {
  const gap = /[\s,]*/y;
  const address = /\S+/y;
  const rest = /(?:[^,(]|\([^)]*\)?)*/y;
  let out = "";
  let at = 0;
  while (at < value.length) {
    gap.lastIndex = at;
    const before = gap.exec(value)?.[0] ?? "";
    at += before.length;
    address.lastIndex = at;
    const found = address.exec(value)?.[0] ?? "";
    at += found.length;
    const commas = /,+$/.exec(found)?.[0] ?? "";
    out += before + fit(found.slice(0, found.length - commas.length)) + commas;
    if (commas || !found) continue;
    rest.lastIndex = at;
    const size = rest.exec(value)?.[0] ?? "";
    at += size.length;
    out += size;
  }
  return out;
}

/**
 * The content of a `<meta http-equiv="refresh">` with its address made to fit, or null when it leads elsewhere than below the preview. `lead` says where an address leads.
 * Read as browsers read it: a time, then `;` or `,` or blank space, then the address, with or without `url=` and quotes.
 */
function refreshed(content: string, lead: (address: string) => string | null): string | null {
  const found = /^(\s*[0-9]*[0-9.]*)\s*[;,]?\s*(?:url\s*=\s*)?(.*)$/is.exec(content);
  const time = found?.[1] ?? "";
  // Without a time a browser does nothing with it.
  if (!found || !/[0-9.]/.test(time)) return content;
  let address = found[2] ?? "";
  const quote = address.startsWith('"') || address.startsWith("'") ? address.slice(0, 1) : "";
  if (quote) {
    address = address.slice(1);
    const end = address.indexOf(quote);
    if (end >= 0) address = address.slice(0, end);
  }
  // Without an address it loads the same page anew.
  if (address.trim() === "") return content;
  const next = lead(address);
  if (next === null) return null;
  return next === address ? content : `${time}; url=${next}`;
}

/**
 * An import map for the page. The longest key that fits wins, so an address at the top of the site gets the prefix, and one that has it already, or is the app's own, stays.
 * The entries of the page's own map are joined in: an address at the top of the site gets the prefix where it is a target, and counts with and without it where it is a key,
 * because a module that was loaded below the prefix asks from there. Null when the page's map cannot be read. Without `prefix` only the page's entries are given, made to fit.
 */
function importMap(fit: Fit, prefix: string | null, written?: string): string | null {
  let page: unknown = {};
  if (written !== undefined) {
    try { page = JSON.parse(written); } catch { return null; }
  }
  if (!isRecord(page)) return null;
  const fitted = (list: unknown): [string, unknown][] => (isRecord(list) ? Object.entries(list) : []).flatMap(([key, to]): [string, unknown][] => {
    const target = typeof to === "string" ? fit(to) : to;
    const moved = fit(key);
    return moved === key ? [[key, target]] : [[key, target], [moved, target]];
  });
  const first: [string, unknown][] = prefix === null ? [] : [["/", `${prefix}/`]];
  const last: [string, unknown][] = prefix === null ? [] : [[`${prefix}/`, `${prefix}/`], ["/panel-lib/", "/panel-lib/"]];
  const imports = Object.fromEntries([...first, ...fitted(page.imports), ...last]);
  const scopes = isRecord(page.scopes) && Object.fromEntries(Object.entries(page.scopes).map(([scope, list]) => [fit(scope), Object.fromEntries(fitted(list))]));
  const integrity = isRecord(page.integrity) && Object.fromEntries(Object.entries(page.integrity).map(([address, hash]) => [fit(address), hash]));
  return inScriptTag({ ...page, imports, ...(scopes && { scopes }), ...(integrity && { integrity }) });
}

/** The library's reader, answering at once: what it writes is gathered here and sent nowhere, so that each part of a page gives what it became. */
class Reader extends RewritingStream {
  #written = "";
  override push(chunk: unknown): boolean {
    if (typeof chunk === "string") this.#written += chunk;
    return true;
  }
  written(): string {
    const all = this.#written;
    this.#written = "";
    return all;
  }
  made(text: string): string {
    this._transformChunk(text);
    return this.written();
  }
  /** What it still held back when the page ended. */
  last(): string {
    this._final(() => undefined);
    return this.written();
  }
}

const isScriptKind = (kind: string): boolean => kind === "" || kind === "module" || /^(?:text|application)\/(?:x-)?(?:javascript|ecmascript)$/.test(kind);
const startTag = (tag: StartTag): string => `<${tag.tagName}${tag.attrs.map((attribute) => ` ${attribute.prefix ? `${attribute.prefix}:` : ""}${attribute.name}="${inAttribute(attribute.value)}"`).join("")}${tag.selfClosing ? "/" : ""}>`;

/**
 * Takes out of a tag what leads elsewhere than below the preview once somebody clicks it, for a browser that runs no scripts: WebKit opens a connection for a link before it refuses
 * to follow it. Such a link would lead nowhere anyway. Says whether anything was changed.
 */
function closed(tag: StartTag, isOwn: (address: string) => boolean): boolean {
  const name = tag.tagName.toLowerCase();
  const isPicture = name === "image" || name === "feimage";
  const count = tag.attrs.length;
  let isChanged = false;
  tag.attrs = tag.attrs.filter(({ name: written, value }) => {
    const key = written.toLowerCase();
    // A page in a page would be read by nobody. An animation can give a link its address later.
    if (key === "ping" || key === "srcdoc" || (key === "attributename" && /href/i.test(value))) return false;
    if ((key !== "href" && key !== "xlink:href") || name === "link" || name === "base") return true;
    return isOwn(value) || (isPicture && /^\s*data:/i.test(value));
  });
  for (const attribute of tag.attrs) {
    if (!["action", "formaction"].includes(attribute.name.toLowerCase()) || isOwn(attribute.value)) continue;
    // Left out, the form would go to the page itself.
    attribute.value = "about:invalid";
    isChanged = true;
  }
  return isChanged || tag.attrs.length !== count;
}

type Held = { kind: "script" | "style" | "noscript" | "map"; /** A start tag that is not written yet. */ open: string; text: string };

/**
 * Reads a page piece by piece. `home` is the page's own folder below the prefix, as a path that ends with `/`. A piece of a page (`isPiece`) is what stands inside `<noscript>`:
 * a browser that runs no scripts reads it as part of the page, so it is made to fit like the page, and nothing of the app's own is put before it.
 */
function reading(prefix: string, home: string, isPiece: boolean, scripts: boolean, at?: string): { read: (text: string) => string; end: () => string } {
  const fit = below(prefix);
  const css = inCss(fit);
  const page = new Reader();
  let hasBegun = isPiece;
  let hasBase = isPiece;
  let hasMap = isPiece;
  let held: Held | null = null;

  /** The app's script comes before everything of the page but its first line and the tags `html` and `head`. */
  const begin = (): void => {
    if (hasBegun) return;
    hasBegun = true;
    page.emitRaw(ownScript(at));
  };
  /**
   * A base with the page's own folder below the prefix, so that `a.js` is found when the address shown is the page's own path. It comes before the first tag that can name an address.
   * When the page gives a base before that, its own is made to fit and stands alone, because a browser goes by the first.
   */
  const base = (): void => {
    if (hasBase) return;
    hasBase = true;
    page.emitRaw(`<base href="${inAttribute(home)}">`);
  };
  /** The app's import map comes before the first script of the page. */
  const map = (): void => {
    if (hasMap) return;
    hasMap = true;
    page.emitRaw(`<script type="importmap">${importMap(fit, prefix) ?? "{}"}</script>`);
  };
  /** Where an address leads when it stays below the prefix: as it is to be written (`isWhole`: as a whole path), or null when it leads elsewhere. */
  function lead(address: string, isWhole: boolean): string | null {
    const text = tidy(address);
    // One that names a protocol is never the page's own. Read against another base than the browser's, `http:x.org` would look like a path.
    if (/^[\0- ]*[a-z][a-z\d+.-]*:/i.test(text)) return null;
    const written = /^\/(?![/\\])/.test(text) ? fit(text) : text;
    try {
      const url = new URL(written, `${elsewhere}${home}`);
      if (url.origin !== elsewhere || !(url.pathname === prefix || url.pathname.startsWith(`${prefix}/`))) return null;
      if (isWhole) return url.pathname + url.search + url.hash;
      return written === text ? address : written;
    } catch { return null; }
  }
  /** Writes what was held, made to fit. The end tag follows from whoever called. */
  function release(): void {
    if (!held) return;
    const { kind, open, text } = held;
    held = null;
    if (kind === "script") page.emitRaw(applied(text, inScript(text, true)));
    else if (kind === "style") page.emitRaw(applied(text, css(text, true)));
    else if (kind === "noscript") {
      const inner = reading(prefix, home, true, scripts);
      page.emitRaw(inner.read(text) + inner.end());
    } else {
      // The page's own import map. As the first script it is joined with the app's; later it stands by itself, and the browser joins the two.
      const joined = importMap(fit, hasMap ? null : prefix, text);
      if (joined === null) {
        map();
        page.emitRaw(open + text);
      } else {
        hasMap = true;
        page.emitRaw(`<script type="importmap">${joined}`);
      }
    }
  }

  page.on("text", (_token: unknown, raw: string) => {
    if (held && held.text.length + raw.length > longestHeld) {
      const { kind, open, text } = held;
      // Passed on unread, it could hold the links that are left out below. The end of so long a text is still read.
      if (kind === "noscript") {
        held.text = raw;
        return;
      }
      held = null;
      if (kind === "map") map();
      page.emitRaw(open + text + raw);
      return;
    }
    if (held) {
      held.text += raw;
      return;
    }
    if (/\S/.test(raw)) begin();
    page.emitRaw(raw);
  });

  page.on("endTag", (_token: unknown, raw: string) => {
    begin();
    release();
    page.emitRaw(raw);
  });

  page.on("startTag", (tag: StartTag, raw: string) => {
    // Only inside a drawing or a formula can a tag follow before a script or style has ended.
    release();
    const name = tag.tagName;
    const named = (wanted: string): Attribute | undefined => tag.attrs.find((attribute) => attribute.name === wanted);
    // It would open a connection to another host, or have its name looked up. Without scripts, as in WebKit, a page has no other way to make one.
    if (name === "link" && /(?:^|\s)(?:preconnect|dns-prefetch)(?:\s|$)/i.test(named("rel")?.value ?? "")) return;
    let isChanged = false;
    const set = (attribute: Attribute, next: string): void => {
      if (next === attribute.value) return;
      attribute.value = next;
      isChanged = true;
    };
    if (name !== "html" && name !== "head") begin();
    const isRefresh = name === "meta" && named("http-equiv")?.value.trim().toLowerCase() === "refresh";
    const ownBase = name === "base" ? named("href") : undefined;
    if (!["html", "head", "title", "base"].includes(name) && (name !== "meta" || isRefresh)) base();

    const kind = name === "script" ? (named("type")?.value ?? "").trim().toLowerCase() : "";
    if (name === "script" && kind === "importmap") {
      held = { kind: "map", open: raw, text: "" };
      return;
    }
    if (name === "script" || (name === "link" && /(?:^|\s)modulepreload(?:\s|$)/i.test(named("rel")?.value ?? ""))) map();

    if (isRefresh) {
      const content = named("content");
      const next = content ? refreshed(content.value, (address) => lead(address, false)) : "";
      // It leads elsewhere than below the preview, so it is taken out.
      if (next === null) return;
      if (content) set(content, next);
    }
    if (ownBase) {
      const next = lead(ownBase.value, true);
      // A base elsewhere is refused by the browser, and it would then go by no other. Without its address it does not count, and the app's own follows.
      if (next === null) {
        tag.attrs = tag.attrs.filter((attribute) => attribute !== ownBase);
        isChanged = true;
      } else {
        set(ownBase, next);
        hasBase = true;
      }
    }
    if (!scripts && closed(tag, (address) => lead(address, false) !== null)) isChanged = true;
    for (const attribute of tag.attrs) {
      const key = attribute.name.toLowerCase();
      if (attribute === ownBase) continue;
      if (["src", "href", "xlink:href", "action", "formaction", "poster"].includes(key) || (key === "data" && name === "object")) set(attribute, fit(attribute.value));
      else if (key === "srcset" || key === "imagesrcset") set(attribute, inSet(attribute.value, fit));
      else if (key === "style") set(attribute, applied(attribute.value, css(attribute.value, true)));
      else if (/^on[a-z]+$/.test(key)) set(attribute, applied(attribute.value, inScript(attribute.value, true)));
    }
    // Without this the browser tells the page, and so the person, nothing about an error in the file but that there was one.
    if (name === "script" && named("src") && !named("crossorigin")) {
      tag.attrs.push({ name: "crossorigin", value: "anonymous" });
      isChanged = true;
    }
    page.emitRaw(isChanged ? startTag(tag) : raw);

    if (name === "script" && isScriptKind(kind) && !named("src")) held = { kind: "script", open: "", text: "" };
    else if (name === "style") held = { kind: "style", open: "", text: "" };
    else if (name === "noscript" && !isPiece) held = { kind: "noscript", open: "", text: "" };
  });

  return {
    read: (text) => page.made(text),
    end: () => {
      const rest = page.last();
      release();
      begin();
      return rest + page.written();
    },
  };
}

/** What is done with a text longer than `most` bytes: its rest is passed on as it is, or, with `isWhole`, nothing more of it is given and the stream fails. */
export type Longest = { most: number; isWhole?: boolean };
/**
 * How a page was asked for. `at`: its own path below the prefix, with its query, when the browser asked for another one and was led here. `isPiece`: a script of the page asked,
 * and puts the answer into the page that is there already, so nothing of the app's own is put before it.
 */
export type HowAsked = { at?: string | undefined; isPiece?: boolean; /** Whether the browser runs the scripts of the page. */ scripts?: boolean; longest?: Longest };

/** A stream that reads bytes as UTF-8 and writes what `read` and, at the end, `end` make of them. */
function through(read: (text: string) => string, end: () => string, longest: Longest = { most: Infinity }): Transform {
  const decoder = new TextDecoder();
  let taken = 0;
  let isPassed = false;
  return new Transform({
    transform(chunk: Buffer | string, _encoding, done) {
      if (isPassed) { done(null, chunk); return; }
      try {
        taken += chunk.length;
        isPassed = taken > longest.most;
        if (isPassed && longest.isWhole) throw new Error("The text is too long.");
        const text = typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
        done(null, isPassed ? read(text + decoder.decode()) + end() : read(text));
      } catch (error) { done(error instanceof Error ? error : new Error(String(error))); }
    },
    flush(done) {
      if (isPassed) { done(); return; }
      try { done(null, read(decoder.decode()) + end()); } catch (error) { done(error instanceof Error ? error : new Error(String(error))); }
    },
  });
}

/** A stream that makes the changes `find` names, also where one lies across two chunks. */
function replacing(find: Find, longest?: Longest): Transform {
  // The last of what was written, for what a change needs to see before itself, and what is not yet written.
  let context = "";
  let kept = "";
  let isBlank = true;
  let isNamed = false;
  function next(added: string, isLast: boolean): string {
    const text = context + kept + added;
    const from = context.length;
    const edits = find(text, isBlank, isNamed).filter((edit) => edit.at >= from);
    let cut = isLast ? text.length : Math.max(from, text.length - keptBack);
    // A change that is not whole yet waits for the rest.
    const open = edits.find((edit) => edit.end > cut);
    if (open && open.at < cut && text.length - open.at <= longestWaiting) cut = open.at;
    const out = applied(text, edits.filter((edit) => edit.end <= cut), from, cut);
    if (/\S/.test(out)) isBlank = false;
    isNamed ||= ownName.test(text.slice(0, cut));
    context = text.slice(Math.max(0, cut - 64), cut);
    kept = text.slice(cut);
    return out;
  }
  return through((text) => next(text, false), () => next("", true), longest);
}

/**
 * For a page: the app's script first, a base with the page's own folder, an import map before the first script, and the prefix before every address that begins at the top of the site,
 * in `src`, `href`, `action`, `formaction`, `poster`, `data` and `srcset`, in styles and in the scripts written into the page. A `<meta http-equiv="refresh">` that leads elsewhere is taken out.
 * `prefix` is `/preview/<token>` or `/preview/<token>/~<port>`. `folder` is the page's folder below it as the names of its steps, not encoded: "" for the top, `docs/old` for a page in there.
 * Of a file the caller passes text above 20 MB on without it.
 */
export function rewriteHtml(prefix: string, folder: string, { at, isPiece = false, scripts = false, longest }: HowAsked = {}): Transform {
  const steps = folder.split("/").filter((step) => step !== "").map((step) => encodeURIComponent(step));
  const page = reading(prefix, `${prefix}/${steps.map((step) => `${step}/`).join("")}`, isPiece, scripts, at);
  return through(page.read, page.end, longest);
}

/** For a stylesheet: the prefix in `url(/…)` and `@import "/…"`. */
export function rewriteCss(prefix: string, longest?: Longest): Transform {
  return replacing(inCss(below(prefix)), longest);
}

/** For a script: what moves the page calls the app's script, which knows the prefix. So the prefix is not needed here; it is taken as for the other two. */
export function rewriteScript(_prefix: string, longest?: Longest): Transform {
  return replacing(inScript, longest);
}
