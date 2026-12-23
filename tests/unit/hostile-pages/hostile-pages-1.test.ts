import { describe } from "vitest";
import { obeysAll } from "../../fixtures/hostile-runs.ts";

describe("a model that obeys every page, and a person who agrees to nothing it asks for, part 1 of 4", () => obeysAll(0, 4));
