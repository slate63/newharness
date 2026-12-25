import { NoticeText } from "@newharness/protocol";
import type { AwayNotice } from "./notices.ts";
import { oneLine, untitled } from "./texts.ts";

/** What a device shows. Plain text on one line each. */
export type Words = { title: string; body: string };
type News = Pick<AwayNotice, "private" | "title" | "state" | "text">;

const app = "NewHarness";
const mostTitle = 100, mostBeginning = 140;
/** Longer than anything that is told, so that something is always cut last, after what hides in it is gone. */
const all = 2000;

/** Marks without a width that turn the direction of writing. `oneLine` takes the others. */
const turns = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
/** What begins like an address, also right after a word of a script that has no spaces, and the name of a host with a path behind it. */
const addresses = /(?:[a-z0-9+.-]{0,30}:\/\/|(?<![\p{Script=Latin}\p{N}])(?:(?:mailto|tel|sms):|www\.)|(?<![\p{L}\p{N}./-])(?:[\p{L}\p{N}-]{1,63}\.){1,9}\p{L}{2,63}(?::\d{1,5})?\/)\S{0,2000}/giu;
const withoutAddresses = (text: string): string => text.replace(addresses, (address) => `[link]${/[.,;:!?)\]}"']{0,9}$/.exec(address)?.[0] ?? ""}`);
const plain = (text: string, most: number): string => oneLine(withoutAddresses(oneLine(text.replace(turns, ""), all)), most);

/** The fixed words of a state, without the problem or reason behind the colon: that can name addresses, files and what a program said. */
function withoutReason(state: string): string {
  const at = state.search(/:(?:\s|$)/);
  return at < 0 ? state : `${state.slice(0, at)}.`;
}

/** What is said of a piece of news. Of a private one it is always only that there is something. */
export function messageFor(news: News, level: NoticeText): Words {
  if (news.private || level === "nothing") return { title: app, body: "Something is waiting for you." };
  const title = plain(news.title, mostTitle) || untitled;
  if (level === "title") return { title, body: plain(withoutReason(news.state), all) };
  return { title, body: [plain(news.state, all), plain(news.text, mostBeginning)].filter(Boolean).join(" ") };
}

/** The words for each level up to this one, so that a device can come to say less while something waits for it, and never more. */
export function upTo(news: News, level: NoticeText): Partial<Record<NoticeText, Words>> {
  const levels = news.private ? ["nothing" as const] : NoticeText.options.slice(0, NoticeText.options.indexOf(level) + 1);
  return Object.fromEntries(levels.map((each) => [each, messageFor(news, each)]));
}

export const duringQuiet = (count: number): Words => ({ title: app, body: `${count} ${count === 1 ? "thing" : "things"} happened during your quiet hours.` });
export const more: Words = { title: app, body: "More is waiting. Open the app." };
export const signedOut: Words = { title: app, body: "You were signed out on this phone." };
export const testWords: Words = { title: app, body: "This is a test." };
