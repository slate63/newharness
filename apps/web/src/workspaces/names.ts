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
