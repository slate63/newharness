import { strings } from "../strings.ts";

const words = strings.api.kinds;

/** A JSON Schema as the description holds it. Nothing about it is taken on trust. */
export type Schema = Record<string, unknown>;
export type ApiDocument = { info?: { version?: string }; paths: Record<string, Record<string, Schema>>; components?: { schemas?: Record<string, Schema> } };
/** One thing a program can ask for. */
export type Entry = {
  id: string;
  tag: string;
  verb: "get" | "post";
  path: string;
  description: string;
  /** It needs a key that may change things. */
  changes: boolean;
  /** A JSON request this page can make. The file routes are not. */
  sendable: boolean;
  needsPassword: boolean;
  /** What stands in the address itself, for the file routes. */
  inAddress: string[];
  params: Schema | null;
  result: Schema | null;
};
export type Row = { name: string; depth: number; kind: string; required: boolean; note: string };

/** A method is taken to change things unless its description says this. A reworded description then asks once too often, never once too few. */
const readingOnly = "Works with every key.";
/** Every whole number has these bounds, so they say nothing. */
const told = (bound: unknown): bound is number => typeof bound === "number" && Math.abs(bound) < Number.MAX_SAFE_INTEGER;
const deepest = 6;

const isObject = (value: unknown): value is Schema => typeof value === "object" && value !== null && !Array.isArray(value);
const at = (value: unknown, ...keys: string[]): unknown => keys.reduce<unknown>((inner, key) => (isObject(inner) ? inner[key] : undefined), value);
const schemaAt = (value: unknown, ...keys: string[]): Schema | null => { const found = at(value, ...keys); return isObject(found) ? found : null; };
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

export function entriesOf(document: ApiDocument): Entry[] {
  const entries: Entry[] = [];
  for (const [path, verbs] of Object.entries(isObject(document.paths) ? document.paths : {})) {
    for (const verb of ["get", "post"] as const) {
      const operation = schemaAt(verbs, verb);
      if (!operation) continue;
      const body = schemaAt(operation, "requestBody", "content", "application/json", "schema");
      const answer = schemaAt(operation, "responses", "200", "content", "application/json", "schema");
      const description = text(operation.description);
      entries.push({
        id: text(operation.operationId) || `${verb} ${path}`, tag: text(list(operation.tags)[0]) || "other", verb, path, description,
        changes: !description.includes(readingOnly), sendable: verb === "post" && path.startsWith("/api/v1/") && body !== null,
        needsPassword: schemaAt(body, "properties", "confirm") !== null,
        inAddress: list(operation.parameters).map((parameter) => text(at(parameter, "name"))).filter(Boolean),
        params: schemaAt(body, "properties", "params"), result: schemaAt(answer, "properties", "result") ?? answer,
      });
    }
  }
  return entries.toSorted((a, b) => a.id.localeCompare(b.id));
}

export function groupsOf(entries: Entry[], filter: string): { tag: string; entries: Entry[] }[] {
  const wanted = filter.trim().toLowerCase();
  const groups = new Map<string, Entry[]>();
  for (const entry of entries) {
    if (wanted && !entry.id.toLowerCase().includes(wanted) && !entry.description.toLowerCase().includes(wanted)) continue;
    groups.set(entry.tag, [...(groups.get(entry.tag) ?? []), entry]);
  }
  return [...groups].map(([tag, found]) => ({ tag, entries: found })).toSorted((a, b) => a.tag.localeCompare(b.tag));
}

type Found = { schema: Schema; name: string | null };
type Schemas = Record<string, Schema>;

/** Follows a reference to what it names. A name that is not there gives nothing. */
const resolve = (schema: Schema, schemas: Schemas): Found | null => {
  let found: Found = { schema, name: null };
  for (let step = 0; step < 10 && typeof found.schema.$ref === "string"; step++) {
    const name = found.schema.$ref.replace(/^.*\//, "");
    const next = schemas[name];
    if (!isObject(next)) return null;
    found = { schema: next, name };
  }
  return typeof found.schema.$ref === "string" ? null : found;
};

const typesOf = (schema: Schema): string[] => list(schema.type).concat(typeof schema.type === "string" ? [schema.type] : []).filter((type): type is string => typeof type === "string");
/** The choices of a schema that is one of several, without the empty one, and whether the empty one was among them. */
const choicesOf = (schema: Schema): { choices: Schema[]; empty: boolean } | null => {
  const all = [...list(schema.anyOf), ...list(schema.oneOf)].filter(isObject);
  if (!all.length) return null;
  const choices = all.filter((choice) => choice.type !== "null");
  return { choices, empty: choices.length < all.length };
};
const hasFields = (schema: Schema): boolean => isObject(schema.properties) && Object.keys(schema.properties).length > 0;
const shown = (value: unknown): string => (typeof value === "string" ? value : JSON.stringify(value));

/** The kind of a value in a few words, and what else is worth knowing about it. */
const describe = (raw: Schema, schemas: Schemas, open: ReadonlySet<string>, depth = 0): { kind: string; notes: string[] } => {
  const found = resolve(raw, schemas);
  if (!found) return { kind: words.anything, notes: [] };
  const { schema, name } = found;
  if (name !== null && open.has(name)) return { kind: name, notes: [] };
  const several = choicesOf(schema);
  if (several) {
    const { choices, empty } = several;
    const emptyNote = empty ? [words.mayBeEmpty] : [];
    if (choices.length === 0) return { kind: words.nothing, notes: [] };
    if (choices.length === 1 || depth >= deepest) { const one = describe(choices[0]!, schemas, open, depth + 1); return { kind: one.kind, notes: [...one.notes, ...emptyNote] }; }
    if (choices.every((choice) => "const" in choice)) return { kind: describe(choices[0]!, schemas, open, depth + 1).kind, notes: [choices.map((choice) => shown(choice.const)).join(", "), ...emptyNote] };
    return { kind: words.oneOf([...new Set(choices.map((choice) => describe(choice, schemas, open, depth + 1).kind))].join(", ")), notes: emptyNote };
  }
  const types = typesOf(schema);
  const type = types.find((one) => one !== "null");
  const notes: string[] = [];
  if (Array.isArray(schema.enum)) notes.push(schema.enum.map(shown).join(", "));
  if ("const" in schema) notes.push(words.always(shown(schema.const)));
  if (typeof schema.format === "string") notes.push(schema.format);
  if (told(schema.minimum)) notes.push(words.atLeast(schema.minimum));
  if (told(schema.maximum)) notes.push(words.atMost(schema.maximum));
  if (typeof schema.minLength === "number" && schema.minLength > 0) notes.push(words.atLeastCharacters(schema.minLength));
  if (typeof schema.maxLength === "number") notes.push(words.atMostCharacters(schema.maxLength));
  if (types.includes("null") && type) notes.push(words.mayBeEmpty);
  const inner = (value: unknown): string => {
    const item = isObject(value) ? resolve(value, schemas) : null;
    if (!item || depth >= deepest) return words.anything;
    return item.name !== null && (open.has(item.name) || hasFields(item.schema)) ? item.name : describe(item.schema, schemas, open, depth + 1).kind;
  };
  const kind =
    type === "string" ? words.text
    : type === "number" || type === "integer" ? words.number
    : type === "boolean" ? words.yesNo
    : type === "array" ? words.listOf(inner(schema.items))
    : type === "object" || hasFields(schema) ? (!hasFields(schema) && isObject(schema.additionalProperties) ? words.groupOf(inner(schema.additionalProperties)) : words.group)
    : types.includes("null") ? words.nothing
    : "const" in schema || Array.isArray(schema.enum) ? words.text
    : words.anything;
  return { kind, notes };
};

export function rowsOf(schema: Schema | null, schemas: Schemas): Row[] {
  const rows: Row[] = [];
  /** The rows of what a value holds: its fields, what its list is of, or its choices. */
  const inside = (raw: Schema, depth: number, open: ReadonlySet<string>): void => {
    if (depth > deepest) return;
    const found = resolve(raw, schemas);
    if (!found || (found.name !== null && open.has(found.name))) return;
    const { schema: value, name } = found;
    const within = name === null ? open : new Set([...open, name]);
    const several = choicesOf(value);
    if (several) {
      const withFields = several.choices.filter((choice) => { const one = resolve(choice, schemas); return one !== null && (hasFields(one.schema) || choicesOf(one.schema) !== null); });
      if (several.choices.length === 1) return inside(several.choices[0]!, depth, within);
      withFields.forEach((choice, index) => {
        rows.push({ name: words.choice(index + 1), depth, kind: describe(choice, schemas, new Set()).kind === words.group ? (resolve(choice, schemas)?.name ?? words.group) : describe(choice, schemas, new Set()).kind, required: false, note: "" });
        inside(choice, depth + 1, within);
      });
      return;
    }
    if (hasFields(value)) {
      const needed = new Set(list(value.required));
      for (const [field, inner] of Object.entries(value.properties as Schema)) {
        if (!isObject(inner)) continue;
        const { kind, notes } = describe(inner, schemas, within);
        rows.push({ name: field, depth, kind, required: needed.has(field), note: notes.join(", ") });
        inside(inner, depth + 1, within);
      }
      return;
    }
    if (isObject(value.items)) return inside(value.items, depth, within);
    if (isObject(value.additionalProperties)) inside(value.additionalProperties, depth, within);
  };
  if (!schema) return rows;
  const top = resolve(schema, schemas);
  if (!top) return rows;
  if (hasFields(top.schema)) inside(schema, 0, new Set());
  else if (typesOf(top.schema).includes("array") && isObject(top.schema.items)) {
    const { kind, notes } = describe(top.schema.items, schemas, new Set());
    const item = resolve(top.schema.items, schemas);
    rows.push({ name: words.each, depth: 0, kind: item && hasFields(item.schema) ? words.group : kind, required: true, note: notes.join(", ") });
    inside(top.schema.items, 1, new Set());
  } else if (typesOf(top.schema).includes("object") && !isObject(top.schema.additionalProperties)) return rows;
  else {
    const { kind, notes } = describe(top.schema, schemas, new Set());
    rows.push({ name: words.value, depth: 0, kind, required: true, note: notes.join(", ") });
    inside(top.schema, 1, top.name === null ? new Set() : new Set([top.name]));
  }
  return rows;
}

/** An empty value of the right kind, with the fields that must be there. */
const emptyOf = (raw: Schema, schemas: Schemas, open: ReadonlySet<string>, depth: number): unknown => {
  const found = resolve(raw, schemas);
  if (!found || depth > deepest || (found.name !== null && open.has(found.name))) return null;
  const { schema, name } = found;
  const within = name === null ? open : new Set([...open, name]);
  if ("const" in schema) return schema.const;
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  const several = choicesOf(schema);
  if (several) return several.empty || !several.choices.length ? null : emptyOf(several.choices[0]!, schemas, within, depth + 1);
  const types = typesOf(schema);
  if (types.includes("null")) return null;
  if (types.includes("string")) return "";
  if (types.includes("number") || types.includes("integer")) return told(schema.minimum) && schema.minimum > 0 ? schema.minimum : told(schema.maximum) && schema.maximum < 0 ? schema.maximum : 0;
  if (types.includes("boolean")) return false;
  if (types.includes("array")) return [];
  if (types.includes("object") || hasFields(schema)) {
    const fields = isObject(schema.properties) ? schema.properties : {};
    return Object.fromEntries(list(schema.required).filter((field): field is string => typeof field === "string" && isObject(fields[field])).map((field) => [field, emptyOf(fields[field] as Schema, schemas, within, depth + 1)]));
  }
  return null;
};

export function skeletonOf(entry: Entry, schemas: Schemas): string {
  const params = entry.params ? emptyOf(entry.params, schemas, new Set(), 0) : null;
  const empty = params === null || (isObject(params) && Object.keys(params).length === 0);
  return JSON.stringify({ ...(empty && !entry.needsPassword ? {} : { params: params ?? {} }), ...(entry.needsPassword ? { confirm: { password: "" } } : {}) }, null, 2);
}

export function curlOf(origin: string, entry: Entry, body: string): string {
  let compact = body.trim() || "{}";
  try {
    const parsed: unknown = JSON.parse(compact);
    // The line is made to be shared and kept. The password and the code are neither.
    const confirm = at(parsed, "confirm");
    if (isObject(confirm)) for (const secret of ["password", "secondFactor"]) if (secret in confirm) confirm[secret] = "...";
    compact = JSON.stringify(parsed);
  } catch { /* Shown as it was typed. */ }
  return `curl ${origin}${entry.path} \\\n  -H "Authorization: Bearer $NEWHARNESS_KEY" \\\n  -d '${compact.replaceAll("'", "'\\''")}'`;
}

export const cleanKey = (pasted: string): string => pasted.trim();
/** A key is plain letters and signs. Anything else, such as a space nobody can see, came along when it was copied and cannot be sent. */
export const keyProblem = (key: string): boolean => key !== "" && !/^[\x21-\x7e]+$/.test(key);

/** The request as it is sent. A password that was not filled in is left out: sent empty, it would count as a wrong one. */
const toSend = (body: string): string => {
  const text = body.trim() || "{}";
  try {
    const parsed: unknown = JSON.parse(text);
    if (!isObject(parsed) || at(parsed, "confirm", "password") !== "") return text;
    const { confirm: _confirm, ...rest } = parsed;
    return JSON.stringify(rest);
  } catch {
    return text;
  }
};

/** What came back, or why nothing did. */
export type Answer = { status: number; milliseconds: number; text: string; cut: boolean } | { problem: string };

/** What to show of an answer's body: pretty JSON when it is JSON, the text as it came otherwise. */
export function readAnswer(status: number, milliseconds: number, body: string, limit = 200_000): Answer {
  let text = body;
  try { text = JSON.stringify(JSON.parse(body), null, 2); } catch { /* Not JSON: a proxy's page, or nothing. */ }
  return { status, milliseconds, text: text.slice(0, limit), cut: text.length > limit };
}

/** Null when the request can be sent. Nothing at all is sent as an empty object. */
export function bodyProblem(body: string): "not-json" | "not-object" | null {
  if (!body.trim()) return null;
  try { return isObject(JSON.parse(body)) ? null : "not-object"; } catch { return "not-json"; }
}

/** What makes the request itself. The protocol client does, as the only part of the interface that reaches the server. */
export type Ask = (path: string, key: string, body: string) => Promise<{ status: number; body: string }>;

/** Asks as a program would and shows what came back. It never throws; a problem with no words means the server could not be reached. */
export async function send(entry: Entry, key: string, body: string, ask: Ask): Promise<Answer> {
  const started = performance.now();
  try {
    const reply = await ask(entry.path, key, toSend(body));
    return readAnswer(reply.status, Math.round(performance.now() - started), reply.body);
  } catch (error) {
    return { problem: error instanceof Error ? error.message : String(error) };
  }
}
