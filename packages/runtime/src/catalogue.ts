import { readFileSync } from "node:fs";
import type { ConformanceRow } from "./conformance.ts";
import type { Sampling } from "./types.ts";

export type CatalogueEntry = {
  id: string;
  name: string;
  publisher: string;
  repository: string;
  quantiser: string;
  file: string;
  bytes: number;
  sha256: string;
  quantisation: string;
  licence: { id: string; url: string; commercial: boolean };
  roles: ("main" | "utility" | "embedding")[];
  capabilities: { vision: boolean; tools: boolean; reasoning: boolean };
  resendReasoning: boolean;
  /** For files under 300 lines, chosen by the edit-format benchmark. Longer ones are always edited by replacing. */
  editFormat?: "replace" | "whole";
  sampling: Sampling;
  /** Measured; null until then. */
  kvBytesPer1kTokens: number | null;
  measured: { hardware: string; build: string; promptPerSecond: number; generatePerSecond: number }[];
  conformance: { tier: "chat" | "agent"; build: string; date: string; pass: boolean; rows: ConformanceRow[] }[];
};

export function readCatalogue(path: string): CatalogueEntry[] {
  return (JSON.parse(readFileSync(path, "utf8")) as { models: CatalogueEntry[] }).models;
}

export type Fit = { label: "fits" | "tight" | "too big" | "not measured"; needBytes: number };
const GB = 1e9;

/** Need = weights + measured KV cost at the loaded window + 2 GB. */
export function fitLabel(entry: Pick<CatalogueEntry, "bytes" | "kvBytesPer1kTokens">, window: number, budgetBytes: number, headroomBytes: number): Fit {
  if (entry.kvBytesPer1kTokens === null) return { label: "not measured", needBytes: entry.bytes + 2 * GB };
  const needBytes = entry.bytes + entry.kvBytesPer1kTokens * (window / 1000) + 2 * GB;
  return { needBytes, label: needBytes <= budgetBytes ? "fits" : needBytes <= budgetBytes + headroomBytes ? "tight" : "too big" };
}
