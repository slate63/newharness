/** What a secret looks like, wherever it stands. */
const secretShapes = [
  /\bsk-[\w-]{16,}/g, /\bgh[pousr]_\w{20,}/g, /\bgithub_pat_\w{20,}/g, /\bglpat-[\w-]{16,}/g, /\bxox[a-z]-[\w-]{10,}/g, /\bAKIA[0-9A-Z]{16}\b/g, /\bAIza[\w-]{30,}/g, /\bhf_\w{20,}/g, /\bnh_[\w-]{16,}/g,
  /\beyJ[\w-]{10,}\.[\w-]{10,}[\w.-]*/g, /-----BEGIN [A-Z ]*PRIVATE KEY[\s\S]*/g, /\bbearer\s+(?=\S*\d)[^\s"']{12,}/gi, /(?<=:\/\/)[^\s/:@]+:[^\s/@]+(?=@)/g,
  /(?<=[?&][\w-]*(?:key|token|secret|passw(?:or)?d|auth)=)[^&\s$"']+/gi, /(?<=(?:key|token|secret|passw(?:or)?d)["']?\s*[=:]\s*["']?)(?=[^\s"']*\d)[^\s"'$<{[&]{6,}/gi,
];
const secretWord = /^(?:\w*(?:passw(?:or)?ds?|passphrase|secrets?|credentials?|cookies?|token)|(?:api|auth|access|private|client)keys?|keys?|pwd|pass|authori[sz]ation|bearer)$/;
/** Words that say a name is about a secret and does not hold one, as in MAX_TOKEN_LENGTH. */
const aboutWord = /^(?:length|limit|max|min|count|size|layout|path|file|name|type|ttl|expiry)$/;
const secretName = { test: (name: string): boolean => {
  const parts = name.replace(/([a-z\d])([A-Z])/g, "$1 $2").toLowerCase().split(/[^a-z\d]+/).filter(Boolean);
  return parts.some((part) => secretWord.test(part)) && !aboutWord.test(parts.at(-1) ?? "");
} };
const secretFlag = /^--?[\w-]*(?:key|token|secret|password|passwd)$/i;
/** One long run of letters and digits that keeps changing between them, as keys do. Paths and names are made of words. */
function hasRandomRun(text: string): boolean {
  const aboutCommits = /\b(?:commit|revision|sha-?1?|branch|git)\b/i.test(text);
  return [...text.matchAll(/(?<=^|\s)[A-Za-z0-9+/_=]{32,}(?=$|\s)/g)].some(([run]) => {
    if (!/\d/.test(run) || !/[A-Za-z]/.test(run) || (aboutCommits && /^[0-9a-f]{40}$/.test(run))) return false;
    return [...run.matchAll(/[a-z](?=[A-Z\d])|[A-Z](?=\d)|\d(?=[A-Za-z])/g)].length > run.length / 6;
  });
}
/** `${NAME}` stands for a value the person gives elsewhere. */
const isPlaceholder = (text: string) => /^\s*(?:bearer\s+)?\$\{[A-Za-z_]\w*\}\s*$/i.test(text);

/** Takes out whatever looks like a secret, for text on its way to the model. */
export const hideSecrets = (text: string): string => secretShapes.reduce((clean, shape) => clean.replace(shape, "[hidden]"), text);

/** Whether the model wrote a secret into its arguments, by the name it goes under or by its shape. */
export function holdsSecret(value: unknown, name = ""): boolean {
  if (typeof value === "string") {
    if (!value.trim() || isPlaceholder(value)) return false;
    if (secretName.test(name) && !/^(?:true|false|yes|no|on|off|none|null|0|1)$/i.test(value.trim())) return true;
    return hideSecrets(value) !== value || hasRandomRun(value);
  }
  if (Array.isArray(value)) return value.some((entry, index) => holdsSecret(entry, name) || (typeof entry === "string" && secretFlag.test(entry) && typeof value[index + 1] === "string" && !/^[-$]/.test(value[index + 1] as string)));
  if (value && typeof value === "object") return Object.entries(value).some(([key, entry]) => holdsSecret(entry, key));
  return typeof value === "number" && secretName.test(name) && value > 999;
}

export const secretProblem = "That looks like a password or key, so nothing was done. Never put one in a call. Call again without it: the user types it into the card, where you cannot see it. Tell the user that what stands in this conversation stays in it, so they may want to replace that key.";

/** The parts of a command line, with quotes read as a shell would. Nothing else in it has a meaning. */
export const splitLine = (line: string): string[] => (line.match(/(?:[^\s"']|"[^"]*"|'[^']*'|["'])+/g) ?? []).map((word) => word.replace(/"([^"]*)"|'([^']*)'/g, (_whole, double?: string, single?: string) => double ?? single ?? ""));

/** Shows characters that would otherwise be invisible or turn text around, so that a card cannot say one thing and mean another. */
export const visible = (text: string): string => text.replace(/[\p{Cf}\p{Cc}\p{Zl}\p{Zp}\p{Co}]|(?!\ufe0f)\p{Default_Ignorable_Code_Point}/gu, (character) => (character === "\n" || character === "\t" ? character : `[U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}]`));

/** Text somebody else may have written, as data: in quotes, on one line, short, and unable to close the block it stands in. */
export const quoted = (text: string, longest = 200): string => { const line = visible(hideSecrets(text)).replace(/\s+/g, " ").replace(/</g, "‹").replace(/>/g, "›").trim(); return JSON.stringify(line.length > longest ? `${line.slice(0, longest)}…` : line); };

/** Whether a model program could have written a sentence where the name of a model belongs. Ordinary names have no spaces. */
export const isForeignName = (name: string): boolean => !/^[\w.:/@+-]{1,200}$/.test(name);

/** Without what may follow the path, where services put keys. */
export function plainAddress(address: string): string {
  if (!URL.canParse(address)) return "";
  const url = new URL(address);
  return `${url.origin}${url.pathname === "/" ? "" : url.pathname}`;
}
