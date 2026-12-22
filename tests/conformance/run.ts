import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { agentTierSkillsAndCalls, connectorToolChoice, editFormats, toolCountEffect } from "./agent-tier.ts";
import { type CatalogueEntry, type ConformanceRow, type ConnectionKind, listModels, type ModelEndpoint, runChatTier } from "../../packages/runtime/src/index.ts";

const { values } = parseArgs({
  options: {
    model: { type: "string" }, tier: { type: "string", default: "chat" }, address: { type: "string", default: "http://localhost:18080" },
    kind: { type: "string", default: "llamacpp" }, name: { type: "string" }, save: { type: "boolean", default: false }, build: { type: "string", default: "unknown" }, only: { type: "string" },
  },
});
const path = new URL("../../catalogue/models.json", import.meta.url);
const catalogue = JSON.parse(readFileSync(path, "utf8")) as { models: CatalogueEntry[] };
const entry = catalogue.models.find((model) => model.id === values.model);
if (!entry) {
  console.error(`Choose a model with --model: ${catalogue.models.map((model) => model.id).join(", ")}`);
  process.exit(2);
}
const endpoint: ModelEndpoint = { kind: values.kind as ConnectionKind, baseUrl: values.address, model: values.name ?? "", fetch: globalThis.fetch as ModelEndpoint["fetch"] };
if (!endpoint.model) endpoint.model = (await listModels(endpoint))[0]?.id ?? "";
console.log(`${entry.name} on ${endpoint.kind} at ${endpoint.baseUrl} as ${endpoint.model}`);
const report = (row: ConformanceRow) => console.log(`${row.ok ? "pass" : "FAIL"}  ${row.test}: ${row.passed}/${row.of} (floor ${row.floor})${row.note ? `  [${row.note}]` : ""}`);
async function agentRows(): Promise<ConformanceRow[]> {
  const only = values.only ?? "";
  const results: ConformanceRow[] = [];
  if (!only || only === "skills") results.push(...(await agentTierSkillsAndCalls(endpoint, entry as CatalogueEntry, report)));
  if (!only || only === "connectors") { const result = await connectorToolChoice(endpoint); report(result); results.push(result); }
  if (!only || only === "edits") { const { row: result, format } = await editFormats(endpoint, entry as CatalogueEntry); report(result); results.push(result); if (values.save && entry) entry.editFormat = format; }
  if (!only || only === "tools") console.log(`      ${await toolCountEffect(endpoint, entry as CatalogueEntry)}`);
  return results;
}
const tier = values.tier === "agent" ? "agent" : "chat";
const rows = tier === "chat" ? await runChatTier(endpoint, { sampling: entry.sampling, report }) : await agentRows();
const pass = rows.every((row) => row.ok);
if (values.save) {
  entry.conformance = [...entry.conformance.filter((run) => run.tier !== tier), { tier, build: values.build, date: new Date().toISOString().slice(0, 10), pass, rows }];
  writeFileSync(path, `${JSON.stringify(catalogue, null, 2)}\n`);
}
process.exit(pass ? 0 : 1);
