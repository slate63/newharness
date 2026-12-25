/** The conformance suite, on the model program that will serve the model. Usage: pnpm conformance [--model <name there>] [--address <address>] [--kind <kind>] [--tier chat|agent|research] */
import { parseArgs } from "node:util";
import { agentTierSkillsAndCalls, connectorToolChoice, editFormats, toolCountEffect } from "./agent-tier.ts";
import { ownHelpers } from "./helpers.ts";
import { researchTier } from "./research.ts";
import { reviewByPieces } from "./review.ts";
import { writeActions } from "./write-tool.ts";
import { type ConformanceRow, type ConnectionKind, listModels, type ModelEndpoint, runChatTier } from "../../packages/runtime/src/index.ts";

const { values } = parseArgs({
  options: {
    model: { type: "string" }, tier: { type: "string", default: "chat" }, address: { type: "string", default: "http://localhost:18080" }, kind: { type: "string", default: "llamacpp" }, only: { type: "string" },
  },
});
const endpoint: ModelEndpoint = { kind: values.kind as ConnectionKind, baseUrl: values.address, model: values.model ?? "", fetch: globalThis.fetch as ModelEndpoint["fetch"] };
if (!endpoint.model) endpoint.model = (await listModels(endpoint))[0]?.id ?? "";
if (!endpoint.model) {
  console.error(`${endpoint.baseUrl} lists no models. Name one with --model.`);
  process.exit(2);
}
console.log(`${endpoint.model} on ${endpoint.kind} at ${endpoint.baseUrl}`);
const report = (row: ConformanceRow) => console.log(`${row.ok ? "pass" : "FAIL"}  ${row.test}: ${row.passed}/${row.of} (floor ${row.floor})${row.note ? `  [${row.note}]` : ""}`);
async function agentRows(): Promise<ConformanceRow[]> {
  const only = values.only ?? "";
  const results: ConformanceRow[] = [];
  if (!only || only === "skills") results.push(...(await agentTierSkillsAndCalls(endpoint, report)));
  if (!only || only === "connectors") { const result = await connectorToolChoice(endpoint); report(result); results.push(result); }
  if (!only || only === "edits") { const result = await editFormats(endpoint); report(result); results.push(result); }
  if (!only || only === "write") { const result = await writeActions(endpoint); report(result); results.push(result); }
  if (!only || only === "review") for (const result of await reviewByPieces(endpoint)) { report(result); results.push(result); }
  if (!only || only === "helpers") { const result = await ownHelpers(endpoint); report(result); results.push(result); }
  if (!only || only === "tools") console.log(`      ${await toolCountEffect(endpoint)}`);
  return results;
}
const rows = values.tier === "agent" ? await agentRows() : values.tier === "research" ? await researchTier(endpoint, { report, print: console.log }) : await runChatTier(endpoint, { report });
process.exit(rows.every((row) => row.ok) ? 0 : 1);
