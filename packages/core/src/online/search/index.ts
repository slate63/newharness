import type { SearchAdapter } from "./adapter.ts";
import { brave } from "./brave.ts";
import { searxng } from "./searxng.ts";
import { tavily } from "./tavily.ts";
import { wikipedia } from "./wikipedia.ts";

/** The services this version can use. */
export const adapters: readonly SearchAdapter[] = [brave, tavily, searxng, wikipedia];
