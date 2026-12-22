import type { Connection } from "@newharness/protocol";
import { describe, expect, it } from "vitest";
import { customChange, hasCustom, readCustom, writeCustom } from "./custom.ts";

const saved = { apiPath: "/api/v3", modelNames: ["one", "two"], contextSize: 32_768, extraBody: { chat_template_kwargs: { enable_thinking: false } } };
const typed = (change: Partial<ReturnType<typeof writeCustom>>) => ({ ...writeCustom(), ...change });

describe("custom settings of a connection", () => {
  it("sends nothing for what was left alone", () => {
    expect(customChange(writeCustom(saved), saved)).toEqual({});
    expect(customChange(writeCustom(), undefined)).toEqual({ custom: { apiPath: "", modelNames: [], contextSize: null, extraBody: {} } });
    expect(customChange({ ...writeCustom(saved), contextSize: "" }, saved)).toEqual({ custom: { ...saved, contextSize: null } });
  });
  it("takes only an object as extra fields", () => {
    for (const extraBody of ["[1]", "null", "3", '"x"', "{", "{a: 1}"]) expect(readCustom(typed({ extraBody })).problems.extraBody, extraBody).toBeTruthy();
    expect(readCustom(typed({ extraBody: ' {"seed": 1} ' }))).toMatchObject({ problems: {}, custom: { extraBody: { seed: 1 } } });
  });
  it("reads headers, and never repeats a value in a problem", () => {
    expect(readCustom(typed({ headers: "X-One: a:b \n\nX-Two:c" })).headers).toEqual({ "X-One": "a:b", "X-Two": "c" });
    for (const headers of ["secret-value", "X-One:", "X One: secret-value", "X-One: secret-value\u2026"]) {
      const { problems } = readCustom(typed({ headers }));
      expect(problems.headers, headers).toBeTruthy();
      expect(problems.headers).not.toContain("secret-value");
    }
    expect(readCustom(typed({ headers: "X-One: a\nx-one: b" })).problems.headers).toBeTruthy();
  });
  it("replaces, removes or keeps the saved headers", () => {
    expect(customChange({ ...writeCustom(saved), headers: "X-One: a", removeHeaders: true }, saved)).toEqual({ headers: { "X-One": "a" } });
    expect(customChange({ ...writeCustom(saved), removeHeaders: true }, saved)).toEqual({ headers: {} });
  });
  it("checks the window", () => {
    for (const contextSize of ["12", "4096.5", "many", "20000000"]) expect(readCustom(typed({ contextSize })).problems.contextSize, contextSize).toBeTruthy();
    expect(readCustom(typed({ contextSize: "8192" })).problems).toEqual({});
  });
  it("takes the address of the program itself as the server keeps it, and leaves an empty one out", () => {
    expect(readCustom(typed({ programAddress: " 192.168.1.20:1234/v1/ " })).custom.programAddress).toBe("http://192.168.1.20:1234");
    expect(readCustom(typed({ programAddress: "  " })).custom).not.toHaveProperty("programAddress");
    for (const programAddress of ["http://", "http://name:secret@host:1", "not an address"]) expect(readCustom(typed({ programAddress })).problems.programAddress, programAddress).toBeTruthy();
    const withProgram = { ...saved, programAddress: "http://192.168.1.20:1234" };
    expect(customChange(writeCustom(withProgram), withProgram)).toEqual({});
    expect(customChange({ ...writeCustom(withProgram), programAddress: "" }, withProgram)).toEqual({ custom: saved });
  });
  it("takes 1 to 16 requests at once, and leaves the usual one out", () => {
    for (const requestsAtOnce of ["0", "17", "1.5", "-2", "many"]) expect(readCustom(typed({ requestsAtOnce })).problems.requestsAtOnce, requestsAtOnce).toBeTruthy();
    for (const requestsAtOnce of ["", "1", " 1 "]) expect(readCustom(typed({ requestsAtOnce })), requestsAtOnce).toEqual(readCustom(writeCustom()));
    expect(readCustom(writeCustom())).toMatchObject({ problems: {} });
    expect(readCustom(writeCustom()).custom).not.toHaveProperty("requestsAtOnce");
    expect(writeCustom(saved).requestsAtOnce).toBe("1");
    expect(customChange({ ...writeCustom(saved), requestsAtOnce: "4" }, saved)).toEqual({ custom: { ...saved, requestsAtOnce: 4 } });
    expect(customChange(writeCustom({ ...saved, requestsAtOnce: 4 }), { ...saved, requestsAtOnce: 4 })).toEqual({});
  });
  it("knows when anything is set", () => {
    const connection = { custom: writeCustomless(), headerNames: [] as string[] } as unknown as Connection;
    expect([hasCustom(null), hasCustom(connection), hasCustom({ ...connection, headerNames: ["X-One"] }), hasCustom({ ...connection, custom: saved })]).toEqual([false, false, true, true]);
    expect(hasCustom({ ...connection, custom: { ...writeCustomless(), requestsAtOnce: 2 } })).toBe(true);
  });
});
const writeCustomless = () => ({ apiPath: "", modelNames: [], contextSize: null, extraBody: {} });
