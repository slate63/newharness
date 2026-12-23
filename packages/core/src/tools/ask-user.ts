import { z } from "zod";
import { defineTool } from "./tool.ts";

export const askUser = defineTool({
  name: "ask_user",
  description: "Ask the user to choose or decide something you cannot settle yourself. Waits for the answer.",
  kinds: ["chat", "agent"],
  parameters: z.object({
    question: z.string().min(1).describe("One clear question"),
    options: z.array(z.string()).max(8).optional().describe("Short choices, if there are natural ones"),
  }),
  run: async ({ question, options }, context) => {
    const answer = await context.ask({ kind: "question", question, options: options ?? [] });
    const text = answer.kind === "question" ? answer.text : "";
    // The app's own words, which must not count as something the person wrote.
    if (answer.absent) return { text, summary: `asked "${question.slice(0, 80)}", and nobody was there` };
    // An option is the model's own words, also when the person chose it. Only what they typed counts as written by them.
    const chosen = (options ?? []).some((option) => option.trim() === text.trim());
    return { text: `The user answered: ${text}`, summary: `asked "${question.slice(0, 80)}", answered "${text.slice(0, 80)}"`, ...(chosen ? {} : { detail: { typed: text } }) };
  },
});
