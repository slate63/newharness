import { describe, expect, it } from "vitest";
import { sameModelName } from "./context.ts";

const both = (a: string, b: string) => [sameModelName(a, b), sameModelName(b, a)];

describe("two names", () => {
  it.each([
    ["publisher/Gemma-3-12B.gguf", "gemma-3-12b"], ["gemma3", "gemma3:latest"], ["gemma-3-12b", "gemma-3-12b:2"], ["hf.co/someone/Gemma-3-GGUF:Q4_K_M", "gemma-3-gguf"], ["gemma-3-12b@q4_k_m", "gemma-3-12b"],
    ["gpt-x", "gpt-x-2026-08-01"], ["gpt-x", "gpt-x-20260801"], ["gpt-x", "gpt-x-0801"], ["maker/gpt-x", "GPT-X-2608"],
    ["gemma-3-12b", "gemma-3-12b-Q4_K_M.gguf"], ["someone/gemma-3-12b-GGUF", "gemma-3-12b-UD-Q4_K_XL.gguf"], ["gemma-3-12b", "gemma-3-12b.i1-IQ4_XS.gguf"], ["gemma-3-12b", "someone/gemma-3-12b-mlx-4bit"],
    ["someone/gemma-3-12b-GGUF:Q4_K_M", "gemma-3-12b"], ["gpt-x-latest", "gpt-x-20260801"],
  ])("%s and %s are the same model", (a, b) => { expect(both(a, b)).toEqual([true, true]); });
  it.each([
    ["gemma3:4b", "gemma3:12b"], ["llama-3", "llama-3-70b"], ["gpt-x", "gpt-x-mini"], ["gpt-x-2026-08-01", "gpt-x-2026-09-01"], ["gpt-x", "gpt-x-9999"], ["gpt-x", "gpt-x-0801-mini"], ["gpt-x", "gpt-xy"], ["gpt-x", ""], ["gpt-x", "maker/"],
    ["gemma-3-4b-Q4_K_M", "gemma-3-12b-Q4_K_M"], ["gemma-3-12b-GGUF:Q4_K_M", "gemma-3-4b-GGUF:Q4_K_M"], ["qwen3", "qwen3-coder-GGUF"], ["-GGUF", "gpt-x"],
  ])("%s and %s are not", (a, b) => { expect(both(a, b)).toEqual([false, false]); });
  it.each(["-i1", "-gguf", "-q4_k_m", ".4bit", "-latest", ":", "@", "/", "-"])("are compared at once also when they repeat %s without end", (piece) => {
    const long = `gpt-x${piece.repeat(200_000)}`;
    const begun = performance.now();
    sameModelName(long, `${long}!`);
    expect(performance.now() - begun).toBeLessThan(2000);
  });
});
