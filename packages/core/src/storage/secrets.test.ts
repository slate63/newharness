import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { FileSecretStore } from "./secrets.ts";

let dir: string;
let keyPath: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nh-secrets-"));
  keyPath = join(dir, "keys", "master.key");
});

describe("the server key", () => {
  it("is made once, private, and kept on the next start", () => {
    new FileSecretStore(dir).set("ada", "token", "kept");
    const key = readFileSync(keyPath);
    expect(key).toHaveLength(32);
    expect(statSync(keyPath).mode & 0o777).toBe(0o400);
    expect(new FileSecretStore(dir).get("ada", "token")).toBe("kept");
    expect(readFileSync(keyPath)).toEqual(key);
  });

  it("raises an error other than a missing file", () => {
    mkdirSync(keyPath, { recursive: true });
    expect(() => new FileSecretStore(dir)).toThrow(/EISDIR/);
  });

  it("never writes over a path that is already taken", () => {
    // Reading a dangling link reports a missing file, as when another process makes the key just after the read.
    mkdirSync(join(dir, "keys"));
    symlinkSync(join(dir, "elsewhere"), keyPath);
    expect(() => new FileSecretStore(dir)).toThrow(/EEXIST/);
    expect(existsSync(join(dir, "elsewhere"))).toBe(false);
  });
});
