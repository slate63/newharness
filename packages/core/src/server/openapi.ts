import * as protocol from "@newharness/protocol";
import { z } from "zod";
import type { UploadRoute } from "../feature.ts";
import type { Handlers } from "./services.ts";

const { ApiProblem, Confirmation, methodAccess, methods } = protocol;

const files: Omit<UploadRoute, "access">[] = [
  { path: "/api/upload", id: "upload", result: protocol.Attachment, text: "Adds a file to a conversation, to be named in conversations.send.", query: ["conversation", "name"] },
  { path: "/api/project-file", id: "projectFile", result: protocol.ProjectFile, text: "Adds a reference file to a project.", query: ["project", "name"] },
  { path: "/api/skill", id: "skill", result: protocol.SkillScan, text: "Scans a skill (.zip, .skill or SKILL.md). Nothing is installed before skills.install.", query: ["name"] },
  { path: "/api/connector-bundle", id: "connectorBundle", result: protocol.ConnectorDraft, text: "Reads a bundle (.mcpb). Nothing is saved before connectors.save.", query: ["name"] },
  { path: "/api/workspace", id: "workspace", result: protocol.Workspace, text: "Makes a workspace from an archive (.zip, .tar or .tar.gz).", query: ["name"] },
];

/** An OpenAPI 3.1 description of every method a key may use, made from the schemas that check the requests. */
export function describeApi(handlers: Handlers, version: string, uploads: readonly UploadRoute[] = []): object {
  const registry = z.registry<{ id: string }>();
  for (const [name, schema] of Object.entries(protocol)) if (schema instanceof z.ZodType && !registry.has(schema)) registry.add(schema, { id: name });
  const known = (schema: z.ZodType, name: string) => {
    if (!registry.has(schema)) registry.add(schema, { id: name });
    return { $ref: `#/components/schemas/${registry.get(schema)?.id}` };
  };
  const json = (schema: object) => ({ content: { "application/json": { schema } } });
  const refused = { default: { description: "Refused. The code says why.", ...json(known(ApiProblem, "ApiProblem")) } };
  const paths: Record<string, object> = {};
  for (const [method, { params, result }] of Object.entries(methods) as [protocol.MethodName, protocol.Method][]) {
    const handler = handlers[method];
    const access = methodAccess[method];
    if (!handler || access === "browser") continue;
    const password = handler.sensitive === undefined || handler.sensitive === false ? "" : handler.sensitive === true ? "Needs the password in confirm." : "Needs the password in confirm for some values.";
    const wanted = known(params, `${method}.params`);
    const mustSend = !params.safeParse({}).success;
    paths[`/api/v1/${method}`] = { post: {
      operationId: method, tags: [method.split(".")[0]],
      description: [access === "read" ? "Works with every key." : "Needs a key that may change things.", handler.administrator ? "Only for administrators." : "", password].filter(Boolean).join(" "),
      requestBody: { required: mustSend || handler.sensitive === true, ...json({
        type: "object", additionalProperties: false, properties: { params: wanted, ...(password ? { confirm: known(Confirmation, "Confirmation") } : {}) },
        ...(mustSend || handler.sensitive === true ? { required: [...(mustSend ? ["params"] : []), ...(handler.sensitive === true ? ["confirm"] : [])] } : {}),
      }) },
      responses: { 200: { description: "Done.", ...json({ type: "object", properties: { result: known(result, `${method}.result`) }, required: ["result"] }) }, ...refused },
    } };
  }
  const problem = { default: { description: "Refused.", ...json({ type: "object", properties: { problem: { type: "string" } }, required: ["problem"] }) } };
  for (const { path, id, result, text, query, access } of [...files.map((file) => ({ ...file, access: "change" })), ...uploads]) {
    paths[path] = { post: {
      operationId: `files.${id}`, tags: ["files"], description: `${text} ${access === "read" ? "Works with every key." : "Needs a key that may change things."}`,
      parameters: query.map((name) => ({ name, in: "query", required: true, schema: { type: "string" } })),
      requestBody: { required: true, content: { "application/octet-stream": {} } }, responses: { 200: { description: "Done.", ...json(known(result, id)) }, ...problem },
    } };
  }
  paths["/api/download/{ticket}"] = { get: {
    operationId: "files.download", tags: ["files"], description: "Fetches a file once, with the ticket a method answered with. A ticket works for a minute.",
    parameters: [{ name: "ticket", in: "path", required: true, schema: { type: "string" } }], responses: { 200: { description: "The file.", content: { "application/octet-stream": {} } }, ...problem },
  } };
  // Only what the paths refer to, directly or through another schema.
  const all = z.toJSONSchema(registry, { io: "input", unrepresentable: "any", uri: (id) => `#/components/schemas/${id}` }).schemas as Record<string, Record<string, unknown>>;
  const schemas: Record<string, object> = {};
  const collect = (value: object): void => {
    for (const [, name = ""] of JSON.stringify(value).matchAll(/"#\/components\/schemas\/([^"/]+)"/g)) {
      if (schemas[name] || !all[name]) continue;
      const { $id: _id, $schema: _schema, ...schema } = all[name];
      collect((schemas[name] = schema));
    }
  };
  collect(paths);
  return {
    openapi: "3.1.0",
    info: { title: "NewHarness", version, description: "Everything the interface can do, for programs. Make a key in Settings, under API, and send it with every request." },
    servers: [{ url: "/" }], security: [{ key: [] }], paths,
    components: { securitySchemes: { key: { type: "http", scheme: "bearer", description: "An API key. It begins with nh_." } }, schemas },
  };
}
