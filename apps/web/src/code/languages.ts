import type { PanelItem } from "@newharness/protocol";

/** Endings of files for each language, by the names the colours know. */
const endings = new Map(Object.entries({
  bash: "sh bash zsh ksh", c: "c h", cpp: "cpp cc cxx hpp hh hxx ino", csharp: "cs csx", css: "css", diff: "diff patch", dockerfile: "dockerfile", go: "go", graphql: "graphql gql",
  ini: "ini toml cfg conf properties", java: "java", javascript: "js mjs cjs jsx", json: "json jsonc json5 jsonl ipynb webmanifest geojson", kotlin: "kt kts", less: "less", lua: "lua",
  makefile: "mk mak", markdown: "md markdown mdx", objectivec: "m mm", perl: "pl pm", php: "php", "php-template": "phtml", powershell: "ps1 psm1 psd1", python: "py pyi pyw", r: "r", ruby: "rb rake gemspec",
  rust: "rs", scss: "scss", sql: "sql", swift: "swift", typescript: "ts mts cts tsx", vbnet: "vb", wasm: "wat", xml: "xml html htm xhtml svg xsd xsl xslt plist rss atom csproj", yaml: "yaml yml",
}).flatMap(([language, list]) => list.split(" ").map((ending) => [ending, language] as const)));

/** Files that are known by their whole name. */
const names = new Map([
  ["dockerfile", "dockerfile"], ["containerfile", "dockerfile"], ["makefile", "makefile"], ["gnumakefile", "makefile"], ["nginx.conf", "nginx"], ["gemfile", "ruby"], ["rakefile", "ruby"],
  [".bashrc", "bash"], [".bash_profile", "bash"], [".profile", "bash"], [".zshrc", "bash"], [".gitconfig", "ini"], [".editorconfig", "ini"], [".npmrc", "ini"],
]);

/** The language a file is written in, by its name. Empty when it is not known. */
export function languageOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const known = names.get(name);
  if (known) return known;
  if (name.startsWith("dockerfile.")) return "dockerfile";
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : (endings.get(name.slice(dot + 1)) ?? "");
}

/** The language the source of a side-panel item is written in. */
export function languageOfItem({ type, language }: Pick<PanelItem, "type" | "language">): string {
  return { code: language, markdown: "markdown", html: "xml", svg: "xml", diagram: "", sheet: "", slides: "markdown" }[type];
}
