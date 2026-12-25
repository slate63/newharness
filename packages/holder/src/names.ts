import { foldedName, isProtected, refusalFor } from "@newharness/core/workspace/files";

/** For the folded name of a file, see `foldedName`: it often holds passwords or keys. */
export const secretNames = String.raw`^(\.env.*|.*\.pem|.*\.key|id_.*|\.netrc|\.npmrc)$`;
const secret = new RegExp(secretNames);
/** Paths begin at the linked folder. Whoever reads or changes such a file asks first, whatever the mode. */
export const isSecret = (path: string): boolean => secret.test(foldedName(path.split("/").at(-1) as string));

/** Text from elsewhere for a line that a person reads: what cannot be seen, or turns the text around, is shown as a number. */
export const seen = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (sign) => `\\u{${(sign.codePointAt(0) as number).toString(16)}}`);

const devices = /^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(COM|LPT)\d)$/;
/** Why nothing is even looked at under this name: Windows would take it for something else, so no rule for names could hold. */
export function spellingRefusal(path: string, system: NodeJS.Platform): string | undefined {
  if (system !== "win32") return undefined;
  const misread = path.split("/").some((step) =>
    // A way to another folder, a hidden part of a file, or a pattern.
    /[\\:*?"<>|]/.test(step)
    // Windows leaves these out.
    || /[. ]$/.test(step)
    // The short name of a file that has a longer one.
    || /~\d+(\.[^.]*)?$/.test(step)
    || devices.test((step.split(".")[0] as string).trimEnd().normalize("NFKC").toUpperCase()));
  return misread ? `${seen(path)} cannot be used as a path on Windows. Give each name as it is listed.` : undefined;
}

/** Why nothing may be changed under this name, or undefined. Names are compared as the most generous disk reads them, because it is not known which one this is. */
export function nameRefusal(path: string, system: NodeJS.Platform): string | undefined {
  const refusal = refusalFor(path, "model") ?? spellingRefusal(path, system);
  if (refusal) return refusal;
  if (/[\p{Cc}\p{Cf}]/u.test(path) || !path.isWellFormed()) return `${seen(path)} cannot be used for a change, because it holds characters that cannot be seen.`;
  return isProtected(path.split("/").map(foldedName).join("/")) ? `${path} is protected and cannot be changed.` : undefined;
}
