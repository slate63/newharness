/** Which keys may open the small window from every program. Nothing here needs Electron, so that it can be checked without it. */

/** What the person pressed: the place of the key, the letter that is on it, and what was held with it. */
export type Keys = { code: string; letter: string; control: boolean; alt: boolean; shift: boolean; meta: boolean };

/** Anything else than exactly this is not taken, whether it comes from a window or from the file. */
export function readKeys(value: unknown): Keys | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { code, letter, control, alt, shift, meta } = value as Record<string, unknown>;
  if (typeof code !== "string" || typeof letter !== "string" || typeof control !== "boolean" || typeof alt !== "boolean" || typeof shift !== "boolean" || typeof meta !== "boolean") return undefined;
  return { code, letter, control, alt, shift, meta };
}

/**
 * How the system and the person call these keys, or undefined when they must not be taken from every other program: whoever types would lose a letter,
 * and with only Control or Command they would lose copying and pasting.
 */
export function nameKeys({ code, letter, control, alt, shift, meta }: Keys, platform: NodeJS.Platform): { accelerator: string; label: string } | undefined {
  const isMac = platform === "darwin", held = [control, alt, shift, meta].filter(Boolean).length;
  const digit = /^Digit([0-9])$/.exec(code)?.[1];
  const isLetter = /^Key[A-Z]$/.test(code) && /^[A-Z]$/.test(letter);
  let key: string, name: string;
  if (code === "Space") {
    if (!control && !alt && !meta) return undefined;
    key = name = "Space";
  } else if (/^F(?:[1-9]|1[0-9]|2[0-4])$/.test(code)) {
    if (held === 0) return undefined;
    key = name = code;
  } else if (digit !== undefined || isLetter) {
    if (held < 2 || (!control && !meta)) return undefined;
    // On Windows these two together are the key that types the third sign of a key, such as @.
    if (platform === "win32" && control && alt && !meta) return undefined;
    name = digit ?? letter;
    // macOS is told the place of a key, and the other systems its letter.
    key = digit ?? (isMac ? code.slice(3) : letter);
  } else return undefined;
  const join = (words: [boolean, string][], last: string): string => [...words.flatMap(([isHeld, word]) => (isHeld ? [word] : [])), last].join("+");
  return {
    accelerator: join([[control, "Control"], [alt, "Alt"], [shift, "Shift"], [meta, "Super"]], key),
    label: join([[control, isMac ? "Control" : "Ctrl"], [alt, isMac ? "Option" : "Alt"], [shift, "Shift"], [meta, isMac ? "Command" : platform === "win32" ? "Windows" : "Super"]], name),
  };
}
