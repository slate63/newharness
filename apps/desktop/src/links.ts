import { withoutUnseen } from "./windows/codes.ts";

/**
 * Links that begin with `newharness:`. Any web page and any mail can call one, so a link only ever brings something in front of the person: a
 * conversation of theirs, a text that is not sent, or the question whether this computer is to be connected.
 */

/** The conversation to show, the text for a new message, or what the server made for a computer that is to join it. */
export type Link = { open: string } | { compose: string } | { connect: string };

/** No longer text comes from a link. */
export const longestText = 4000;
/** Every letter of a text can take nine signs in a link. */
const longestLink = 10 * longestText;
const longestJoin = 2000;

/** Whether a text is meant as a link of the app, good or not. */
export const looksLikeLink = (text: string): boolean => /^\s*newharness:/i.test(text);

/** Null for whatever is not exactly one of the three. Some systems put a slash before the question mark. */
export function readLink(text: string): Link | null {
  // A link holds none of these as they are. Left in, a line end would vanish or end the link early, depending on who reads it.
  if (text.length > longestLink || /[\s\p{C}]/u.test(text)) return null;
  const [, place, rest = ""] = /^newharness:\/\/(conversation|new|connect)(.*)$/iu.exec(text) ?? [];
  switch (place) {
    case "conversation": {
      const id = /^\/([\w-]{1,64})\/?$/.exec(rest)?.[1];
      return id === undefined ? null : { open: id };
    }
    case "new": {
      const given = /^\/?\?text=([^&#]*)$/.exec(rest)?.[1], said = given === undefined ? undefined : decoded(given);
      if (said === undefined || said.length > longestText) return null;
      const compose = readable(said);
      return compose === "" ? null : { compose };
    }
    case "connect": {
      const join = /^\/?\?join=(nhj1\.[\w-]+)$/.exec(rest)?.[1];
      return join === undefined || join.length > longestJoin ? null : { connect: join };
    }
    default: return null;
  }
}

function decoded(text: string): string | undefined {
  try { return decodeURIComponent(text.replaceAll("+", " ")); } catch { return undefined; }
}
/**
 * The person sends this in their own name, so it holds nothing that they cannot see. Long gaps and rows of empty lines are cut short, because they
 * could push a part of it out of sight.
 */
const readable = (text: string): string =>
  text.replace(/\r\n?|[\p{Zl}\p{Zp}]/gu, "\n").split("\n").map((line) => withoutUnseen(line, false).trimEnd()).join("\n").replace(/\n{4,}/g, "\n\n\n").trim();
