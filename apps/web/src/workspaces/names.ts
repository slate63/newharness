/** What a cloned repository is called unless the user says otherwise. */
export function nameFromUrl(url: string): string {
  const last = url.trim().replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").at(-1) ?? "";
  return last.includes(":") ? "" : last.replace(/\.git$/, "");
}

/** The folders on the way to a path, for finding the way back. */
export function crumbs(path: string): { name: string; path: string }[] {
  const parts = path.split("/").filter(Boolean);
  return parts.map((name, index) => ({ name, path: parts.slice(0, index + 1).join("/") }));
}

/** A path from the top of the workspace, which is "" here. The server's lists begin theirs with /workspace. */
export const inside = (path: string): string => path.replace(/^\/workspace(\/|$)/, "");
export const nameOf = (path: string): string => path.split("/").at(-1) ?? path;
export const folderOf = (path: string): string => path.split("/").slice(0, -1).join("/");
export const joined = (folder: string, name: string): string => (folder === "" ? name : `${folder}/${name}`);
export const isBelow = (path: string, folder: string): boolean => folder === "" || path === folder || path.startsWith(`${folder}/`);

/** Whether a change to these paths may show in this file or folder. No paths at all mean that anything may have changed. */
export const touches = (path: string, changed: readonly string[]): boolean =>
  changed.length === 0 || changed.map((each) => each.replace(/\/$/, "")).some((each) => isBelow(each, path) || isBelow(path, each));
