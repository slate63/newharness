import { LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { languageOf } from "../code/languages.ts";

/** Names used elsewhere in the interface that the editor's list calls something else. */
const others = new Map([["objectivec", "Objective-C"], ["vbnet", "VB.NET"], ["wasm", "WebAssembly"], ["php-template", "PHP"], ["py", "Python"], ["md", "Markdown"]]);
const plain = new Set(["", "text", "plaintext", "txt"]);

const named = (name: string): LanguageDescription | null => LanguageDescription.matchLanguageName(languages, others.get(name) ?? name, false);

/** The language of a name, a path or a file ending. Without one the text is plain. What it needs is loaded with its `load`. */
export function languageFor(given: string): LanguageDescription | null {
  const name = given.trim().toLowerCase();
  if (plain.has(name)) return null;
  const file = given.slice(given.lastIndexOf("/") + 1);
  return named(name) ?? LanguageDescription.matchFilename(languages, file) ?? named(languageOf(file)) ?? LanguageDescription.matchFilename(languages, `file.${name}`);
}
