import { expect, it } from "vitest";
it("shows only what failed", () => { expect({ a: 1 }).toEqual({ a: 2 }); });
