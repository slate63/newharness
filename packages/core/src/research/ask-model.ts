import { completeChat, type JsonSchema, ModelError } from "@newharness/runtime";
import { z } from "zod";
import { type Ask, systems } from "./prompts.ts";
import type { Piece, Run } from "./run.ts";
import type { ResearchStep } from "./store.ts";

/** Longer than any of these answers takes, also on a slow computer. After that it counts as no answer. */
const answersWithin = 10 * 60_000;
const mostTries = 20;

/** The schema as programs take it: without limits for whole numbers that nobody set. */
function forProgram(schema: z.ZodType): JsonSchema {
  const { $schema: _schema, ...plain } = z.toJSONSchema(schema, { override: ({ jsonSchema }) => { if (jsonSchema.type === "integer") { delete jsonSchema.minimum; delete jsonSchema.maximum; } } });
  return plain;
}

/** The JSON that begins at this place. Of one that was cut short, all that was finished. */
function jsonFrom(text: string, start: number): unknown {
  const open: string[] = [];
  let quoted = false, finished = "";
  for (let at = start; at < text.length; at++) {
    const sign = text.charAt(at);
    if (quoted) { if (sign === "\\") at++; else if (sign === "\"") quoted = false; }
    else if (sign === "\"") quoted = true;
    else if (sign === "{" || sign === "[") open.push(sign === "{" ? "}" : "]");
    else if (sign === "}" || sign === "]") {
      if (open.pop() !== sign) break;
      finished = text.slice(start, at + 1) + open.toReversed().join("");
      if (!open.length) break;
    }
  }
  try { return JSON.parse(finished); } catch { return undefined; }
}
/** The first JSON object in a reply that has the wanted form. */
export function objectIn<T>(reply: string, schema: z.ZodType<T>): T | undefined {
  let start = reply.indexOf("{");
  for (let tries = 0; start >= 0 && tries < mostTries; tries++, start = reply.indexOf("{", start + 1)) {
    const read = schema.safeParse(jsonFrom(reply, start));
    if (read.success) return read.data;
  }
  return undefined;
}
/** The entries of a reply in lines. None at all is no answer. */
function entriesIn<T>(reply: string, schema: z.ZodType<T>, read: (lines: string[]) => unknown): T | undefined {
  const answer = read(reply.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("```")));
  if (Object.values(answer as object).every((value) => value === undefined || value === "" || (Array.isArray(value) && !value.length))) return undefined;
  const checked = schema.safeParse(answer);
  return checked.success ? checked.data : undefined;
}

/**
 * Asks the model inside a piece of work. An answer that does not have its form is asked for once more in lines. Undefined when that has no use
 * either: each step knows what it does then. A question that is too long for the model fails with an "overflow".
 */
export async function askIn<T>({ atModel }: Pick<Piece, "atModel">, { message, schema, lines, maxTokens }: Ask<T>): Promise<T | undefined> {
  const ask = (system: string, content: string, responseSchema?: JsonSchema) => atModel(async ({ endpoint }, signal) => (await completeChat(endpoint, {
    messages: [{ role: "system", content: system }, { role: "user", content }],
    maxTokens, reasoning: "off", signal: AbortSignal.any([signal, AbortSignal.timeout(answersWithin)]), ...(responseSchema ? { responseSchema } : {}),
  })).message.content);
  if (!schema) return ((await ask(systems.text, message)).trim() || undefined) as T | undefined;
  const reply = await ask(systems.json, message, forProgram(schema)).catch((error: unknown) => {
    // Some programs take no schema.
    if (lines && error instanceof ModelError && error.code === "refused" && (error.status === 400 || error.status === 422)) return "";
    throw error;
  });
  const answer = objectIn(reply, schema);
  if (answer !== undefined || !lines) return answer;
  return entriesIn(await ask(systems.lines, `${message}\n${lines.form}`), schema, lines.read);
}

export const isTooLong = (error: unknown): boolean => error instanceof ModelError && error.code === "overflow";
/** One answer of the model as a piece of its own, which is kept. A question that is too long for the model has no answer. */
export function askModel<T>(run: Run, step: ResearchStep, key: string, ask: Ask<T>): Promise<T | undefined> {
  return run.piece(step, key, (piece) => askIn(piece, ask).catch((error: unknown) => { if (isTooLong(error)) return undefined; throw error; }));
}
