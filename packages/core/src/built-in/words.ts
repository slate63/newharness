/** What a secret looks like, wherever it stands. */
const secretShapes = [
  /\bsk-[\w-]{16,}/g, /\bgh[pousr]_\w{20,}/g, /\bgithub_pat_\w{20,}/g, /\bglpat-[\w-]{16,}/g, /\bxox[a-z]-[\w-]{10,}/g, /\bAKIA[0-9A-Z]{16}\b/g, /\bAIza[\w-]{30,}/g, /\bhf_\w{20,}/g, /\bnh_[\w-]{16,}/g,
  /\beyJ[\w-]{10,}\.[\w-]{10,}[\w.-]*/g, /-----BEGIN [A-Z ]*PRIVATE KEY[\s\S]*/g, /\bbearer\s+(?=\S*\d)[^\s"']{12,}/gi, /(?<=:\/\/)[^\s/:@]+:[^\s/@]+(?=@)/g,
  /(?<=[?&][\w-]*(?:key|token|secret|passw(?:or)?d|auth)=)[^&\s$"']+/gi, /(?<=(?:key|token|secret|passw(?:or)?d)["']?\s*[=:]\s*["']?)(?=[^\s"']*\d)[^\s"'$<{[&]{6,}/gi,
];
const secretName = /key|token(?!s)|secret|passw|credential|cookie|authori[sz]ation|bearer/i;
const secretFlag = /^--?[\w-]*(?:key|token|secret|password|passwd)$/i;
/** One long run of letters and digits, as keys are and names are not. */
const randomRun = /(?:^|\s)(?=[A-Za-z0-9+/_=]*\d)(?=[A-Za-z0-9+/_=]*[A-Za-z])[A-Za-z0-9+/_=]{32,}(?=$|\s)/;
/** `${NAME}` stands for a value the person gives elsewhere. */
const isPlaceholder = (text: string) => /^\s*(?:bearer\s+)?\$\{[A-Za-z_]\w*\}\s*$/i.test(text);

/** Takes out whatever looks like a secret, for text on its way to the model. */
export const hideSecrets = (text: string): string => secretShapes.reduce((clean, shape) => clean.replace(shape, "[hidden]"), text);

/** Whether the model wrote a secret into its arguments, by the name it goes under or by its shape. */
export function holdsSecret(value: unknown, name = ""): boolean {
  if (typeof value === "string") {
    if (!value.trim() || isPlaceholder(value)) return false;
    if (secretName.test(name) && !/^(?:true|false|yes|no|none|null)$/i.test(value.trim())) return true;
    return hideSecrets(value) !== value || randomRun.test(value);
  }
  if (Array.isArray(value)) return value.some((entry, index) => holdsSecret(entry, name) || (typeof entry === "string" && secretFlag.test(entry) && typeof value[index + 1] === "string" && !/^[-$]/.test(value[index + 1] as string)));
  if (value && typeof value === "object") return Object.entries(value).some(([key, entry]) => holdsSecret(entry, key));
  return typeof value === "number" && secretName.test(name) && value > 999;
}

/** Shows characters that would otherwise be invisible or turn text around, so that a card cannot say one thing and mean another. */
export const visible = (text: string): string => text.replace(/[\p{Cf}\p{Cc}\p{Zl}\p{Zp}\p{Co}\u115f\u1160\u3164\uffa0]/gu, (character) => (character === "\n" || character === "\t" ? character : `[U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}]`));

/** Text somebody else may have written, as data: in quotes, on one line, short, and unable to close the block it stands in. */
export const quoted = (text: string, longest = 200): string => { const line = visible(hideSecrets(text)).replace(/\s+/g, " ").replace(/</g, "‹").replace(/>/g, "›").trim(); return JSON.stringify(line.length > longest ? `${line.slice(0, longest)}…` : line); };

/** Without what may follow the path, where services put keys. */
export function plainAddress(address: string): string {
  if (!URL.canParse(address)) return "";
  const url = new URL(address);
  return `${url.origin}${url.pathname === "/" ? "" : url.pathname}`;
}
