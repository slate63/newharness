import type { PendingRequest } from "@newharness/protocol";

export type FormField = Extract<PendingRequest, { kind: "form" }>["fields"][number];
export type Entered = Record<string, string>;

export const startValues = (fields: FormField[]): Entered => Object.fromEntries(fields.map((field) => [field.name, field.initial || (field.type === "boolean" ? "false" : "")]));

/** What goes back to the connector, or which fields still need attention. Empty optional fields are left out. */
export function readEntered(fields: FormField[], entered: Entered): { values: Record<string, string | number | boolean>; problems: Record<string, "required" | "number"> } {
  const values: Record<string, string | number | boolean> = {};
  const problems: Record<string, "required" | "number"> = {};
  for (const { name, type, required } of fields) {
    const text = entered[name] ?? "";
    if (type === "boolean") values[name] = text === "true";
    else if (text.trim() === "") {
      if (required) problems[name] = "required";
    } else if (type === "number") {
      const number = Number(text.trim().replace(",", "."));
      if (Number.isFinite(number)) values[name] = number;
      else problems[name] = "number";
    } else values[name] = text;
  }
  return { values, problems };
}
