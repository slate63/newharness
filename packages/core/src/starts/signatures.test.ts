import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { sha256 } from "../storage/ids.ts";
import { checkCall } from "./signatures.ts";

const at = Date.parse("2026-12-23T10:00:00Z");
const secret = `st_${Buffer.alloc(32, 0xfb).toString("base64url")}`;
const body = Buffer.from('{"a":1}');
const refused = { ok: false, key: null };
const hex = (key: string, bytes: Buffer = body) => createHmac("sha256", key).update(bytes).digest("hex");

describe("a secret that is sent along", () => {
  it("is accepted only whole, and counts every call that brings no key", () => {
    expect(checkCall("secret", { authorization: `Bearer ${secret}` }, body, secret, at)).toEqual({ ok: true, key: null });
    expect(checkCall("secret", { authorization: `Bearer ${secret}`, "idempotency-key": "" }, body, secret, at)).toEqual({ ok: true, key: null });
    for (const authorization of [undefined, "", "Bearer", "Bearer ", secret, `Basic ${secret}`, `Bearer ${secret.slice(0, -1)}`, `Bearer ${secret}x`, `Bearer ${secret} x`]) expect(checkCall("secret", { authorization }, body, secret, at)).toEqual(refused);
  });
  it("gives the same key for the same Idempotency-Key, whatever its length", () => {
    const keyOf = (text: string) => checkCall("secret", { authorization: `Bearer ${secret}`, "idempotency-key": text }, body, secret, at).key;
    expect(keyOf("one")).toBe(keyOf("one"));
    expect(keyOf("one")).not.toBe(keyOf("two"));
    expect(keyOf("x".repeat(8000))).toHaveLength(64);
  });
});

describe("GitHub", () => {
  it("is checked as in its published example", () => {
    const signed = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";
    const hello = Buffer.from("Hello, World!");
    expect(checkCall("github", { "x-hub-signature-256": signed }, hello, "It's a Secret to Everybody", at)).toEqual({ ok: true, key: sha256(hello) });
    expect(checkCall("github", { "x-hub-signature-256": signed }, Buffer.from("Hello, World?"), "It's a Secret to Everybody", at)).toEqual(refused);
    expect(checkCall("github", { "x-hub-signature-256": signed.slice(7) }, hello, "It's a Secret to Everybody", at)).toEqual(refused);
  });
  it("is not accepted without a signature, or with one of another kind", () => {
    expect(checkCall("github", {}, body, secret, at)).toEqual(refused);
    expect(checkCall("github", { authorization: `Bearer ${secret}`, "x-gitlab-token": secret, "x-forgejo-signature": hex(secret) }, body, secret, at)).toEqual(refused);
  });
});

describe("Forgejo and Gitea", () => {
  it.each(["x-forgejo-signature", "x-gitea-signature"])("are checked by %s", (name) => {
    expect(checkCall("forgejo", { [name]: hex(secret) }, body, secret, at)).toEqual({ ok: true, key: sha256(body) });
    expect(checkCall("forgejo", { [name]: hex(secret) }, Buffer.from('{"a":2}'), secret, at)).toEqual(refused);
    expect(checkCall("forgejo", { [name]: hex("other") }, body, secret, at)).toEqual(refused);
  });
});

/** Signed as Standard Webhooks says. */
const standard = (seconds: number, change: Record<string, string> = {}) => {
  const time = String(Math.floor(at / 1000) + seconds);
  const signature = createHmac("sha256", Buffer.alloc(32, 0xfb)).update(`msg_1.${time}.${body.toString()}`).digest("base64");
  return { "webhook-id": "msg_1", "webhook-timestamp": time, "webhook-signature": `v1,${signature}`, ...change };
};

describe("Standard Webhooks", () => {
  it("is checked as in the example of its libraries", () => {
    const headers = { "webhook-id": "msg_p5jXN8AQM9LWM0D4loKWxJek", "webhook-timestamp": "1614265330", "webhook-signature": "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=" };
    const example = Buffer.from('{"test": 2432232314}');
    // The key that Standard Webhooks prints as its example. In one piece, scanners take it for a real one.
    const published = ["whsec", "MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw"].join("_");
    expect(checkCall("standard", headers, example, published, 1_614_265_330_000)).toEqual({ ok: true, key: sha256(example) });
  });
  it("takes a time up to five minutes off, and no more", () => {
    for (const seconds of [-300, 0, 300]) expect(checkCall("standard", standard(seconds), body, secret, at).ok).toBe(true);
    for (const seconds of [-301, 301]) expect(checkCall("standard", standard(seconds), body, secret, at)).toEqual(refused);
  });
  it("takes one right signature among several, and refuses a changed part", () => {
    const right = standard(0);
    expect(checkCall("standard", { ...right, "webhook-signature": `v1,AAAA v1a,x ${right["webhook-signature"]}` }, body, secret, at).ok).toBe(true);
    const changes: Record<string, string>[] = [{ "webhook-id": "msg_2" }, { "webhook-id": "" }, { "webhook-timestamp": String(Number(right["webhook-timestamp"]) + 1) }, { "webhook-timestamp": "soon" }, { "webhook-signature": "" }, { "webhook-signature": right["webhook-signature"].slice(3) }];
    for (const change of changes) expect(checkCall("standard", { ...right, ...change }, body, secret, at)).toEqual(refused);
    expect(checkCall("standard", right, Buffer.from('{"a":2}'), secret, at)).toEqual(refused);
  });
});

describe("GitLab", () => {
  it("is checked by its signature, whose key is the body", () => {
    expect(checkCall("gitlab", standard(0), body, secret, at)).toEqual({ ok: true, key: sha256(body) });
    expect(checkCall("gitlab", standard(301), body, secret, at)).toEqual(refused);
  });
  it("is checked by its token, which signs nothing, so that the key is the one it names", () => {
    expect(checkCall("gitlab", { "x-gitlab-token": secret }, body, secret, at)).toEqual({ ok: true, key: null });
    expect(checkCall("gitlab", { "x-gitlab-token": secret, "idempotency-key": "one" }, body, secret, at).key).toHaveLength(64);
    expect(checkCall("gitlab", { "x-gitlab-token": `${secret}x` }, body, secret, at)).toEqual(refused);
  });
});
