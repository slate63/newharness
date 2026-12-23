import { DOMParser } from "linkedom";

/** One thing a calendar or contacts server keeps: where it lies, in which version, and what is in it. */
export type DavObject = { address: string | null; version: string | null; data: string };

type Element = { localName: string; textContent: string | null; children: Iterable<Element> };
const named = (parent: Element, name: string): Element[] => [...parent.children].filter((child) => child.localName.replace(/^.*:/, "").toLowerCase() === name);
const text = (parent: Element, name: string): string | null => named(parent, name)[0]?.textContent ?? null;

/** The things in the answer to a REPORT. A text that is no such answer is one thing itself, such as a whole calendar behind a link. */
export function objectsIn(answer: string): DavObject[] {
  if (!/^\uFEFF?\s*</.test(answer)) return [{ address: null, version: null, data: answer }];
  const root = (new DOMParser().parseFromString(answer, "text/xml") as unknown as { documentElement: Element | null }).documentElement;
  if (!root || !/(^|:)multistatus$/i.test(root.localName)) throw new Error("This is no list of a server.");
  return named(root, "response").flatMap((response) => named(response, "propstat").flatMap((part) => {
    const status = text(part, "status");
    if (status !== null && !/\s2\d\d(\s|$)/.test(status)) return [];
    return named(part, "prop").flatMap((properties) => {
      const data = text(properties, "calendar-data") ?? text(properties, "address-data");
      return data === null ? [] : [{ address: text(response, "href")?.trim() ?? null, version: text(properties, "getetag")?.trim() ?? null, data }];
    });
  }));
}
