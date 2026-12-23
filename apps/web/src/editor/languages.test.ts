import { expect, it } from "vitest";
import { languageFor } from "./languages.ts";

it.each([
  ["markdown", "Markdown"], ["python", "Python"], ["C++", "C++"], ["csharp", "C#"], ["html", "HTML"], ["objectivec", "Objective-C"], ["vbnet", "VB.NET"], ["wasm", "WebAssembly"],
  ["py", "Python"], ["yml", "YAML"], ["src/app.tsx", "TSX"], ["notes/README.md", "Markdown"], ["Dockerfile", "Dockerfile"], ["home/.bashrc", "Shell"], ["page.vue", "Vue"], ["logo.svg", "XML"],
])("reads %s as %s", (given, name) => {
  expect(languageFor(given)?.name).toBe(name);
});

it.each(["", "text", "plaintext", "mermaid", "notes.txt", "LICENSE", "file.unknown"])("takes %j as plain text", (given) => {
  expect(languageFor(given)).toBeNull();
});
