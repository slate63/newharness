import type { Research, ResearchSize } from "@newharness/protocol";

/** The most that each size may use, to be named before there is a research that says it. The server has the same, and a test compares them. */
export const sizeLimits: Record<ResearchSize, Research["limits"]> = {
  short: { searches: 6, pages: 8, minutes: 10 }, standard: { searches: 12, pages: 20, minutes: 30 }, thorough: { searches: 30, pages: 50, minutes: 90 },
};
