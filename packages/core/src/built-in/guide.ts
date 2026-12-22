import { readFileSync } from "node:fs";
import { lexicalScores } from "../search/rank.ts";

const longest = 6000;
type Section = { title: string; text: string };

/** The guide's sections, each with what stands under its smaller headings. */
function sections(text: string): Section[] {
  const found: Section[] = [];
  let fenced = false;
  let main: Section | undefined;
  let part: Section | undefined;
  for (const line of text.split("\n")) {
    if (line.startsWith("```")) fenced = !fenced;
    const heading = fenced ? null : /^(##|###) (.+)$/.exec(line);
    if (heading?.[1] === "##") { found.push((main = { title: heading[2] as string, text: "" })); part = undefined; continue; }
    if (heading && main) found.push((part = { title: heading[2] as string, text: "" }));
    if (main) main.text += `${line}\n`;
    if (part && !heading) part.text += `${line}\n`;
  }
  return found;
}

/** The part of the administration guide that fits a question best, or its headings. */
export function readGuide(file: string, topic: string): string {
  const all = sections(readFileSync(file, "utf8"));
  const headings = `The guide has these topics:\n${all.map((section) => `- ${section.title}`).join("\n")}`;
  if (!topic.trim()) return headings;
  // What a section is called says more than a word somewhere inside it.
  const byTitle = lexicalScores(topic, all.map((section) => section.title));
  const byText = lexicalScores(topic, all.map((section) => section.text));
  const best = all.map((section, index) => ({ section, score: (byTitle[index] ?? 0) * 3 + (byText[index] ?? 0) })).sort((a, b) => b.score - a.score)[0];
  if (!best || best.score <= 0) return `Nothing in the guide fits "${topic.slice(0, 80)}". ${headings}`;
  const { title, text } = best.section;
  const body = text.trim();
  if (body.length <= longest) return `${title}\n\n${body}`;
  return `${title}\n\n${body.slice(0, body.lastIndexOf("\n", longest))}\n\n[The section goes on. Ask for one of its parts: ${[...body.matchAll(/^### (.+)$/gm)].map((match) => match[1]).join(", ")}.]`;
}
