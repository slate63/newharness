import { belongsInSkill, packZip } from "./zip.ts";

/** One upload made from a folder the user picked. The folder's own name comes first in every path. */
export async function zipFolder(files: File[], belongs: (path: string) => boolean = belongsInSkill): Promise<File> {
  const kept = files.map((file) => ({ file, path: file.webkitRelativePath || file.name })).filter(({ path }) => belongs(path));
  const entries = await Promise.all(kept.map(async ({ file, path }) => ({ path, bytes: new Uint8Array(await file.arrayBuffer()) })));
  return new File([packZip(entries)], `${kept[0]?.path.split("/")[0] || "folder"}.zip`);
}

/** A new skill written in the page, packed under its own name so the folder and the name agree. */
export function zipNewSkill(name: string, description: string, instructions: string): File {
  // JSON strings are valid YAML, which keeps quotes and colons in the description intact.
  const manifest = `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${instructions.trim()}\n`;
  return new File([packZip([{ path: `${name}/SKILL.md`, bytes: new TextEncoder().encode(manifest) }])], `${name}.zip`);
}
