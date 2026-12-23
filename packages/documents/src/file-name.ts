/** The title as the name of a file. Letters of every language stay; what a disk or a header could not take goes. */
export function fileName(title: string, ending: string): string {
  const name = title.replace(/[^\p{L}\p{N} ._-]/gu, "").trim().slice(0, 80) || "item";
  return name.toLowerCase().endsWith(`.${ending.toLowerCase()}`) ? name : `${name}.${ending}`;
}
