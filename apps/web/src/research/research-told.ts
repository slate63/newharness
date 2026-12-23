import { strings } from "../strings.ts";

/** One line for a notice about research: what the assistant was told of it. Nothing for any other notice. */
export function researchTold(label: string, text: string): string | undefined {
  if (!label.startsWith("research:")) return undefined;
  // The beginning is the app's own. Behind it can stand words of the person or of a page.
  const words = strings.research.told;
  return text.startsWith("The research is finished") ? words.finished : text.startsWith("The research failed") ? words.failed : text.startsWith("The user cancelled") ? words.cancelled : words.started;
}
