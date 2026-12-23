import { decide, type EgressPolicy } from "@newharness/nethelper";
import { describe, expect, it } from "vitest";
import type { DeviceRow } from "./devices.ts";
import { post } from "./post.ts";

const place = "push.example.org:443", secret = "zanzibar";
const device: DeviceRow = {
  id: "d", userId: "u", sessionId: null, kind: "webhook", name: "Phone", origin: "http://nas:8080", kinds: [], text: "nothing", quiet: null, paused: null, failures: 0,
  secret: { url: `https://push.example.org/${secret}` },
};
/** What is said when no connection came about, for this reason. */
const said = async (cause: Error) => {
  const sent = await post(() => () => Promise.reject(new TypeError("fetch failed", { cause })), device, {}, {}, new AbortController().signal);
  return sent.ok ? "" : sent.problem;
};

describe("what is said when a notification could not be sent", () => {
  it("knows each refusal of the network helper", async () => {
    const refusal = (policy: Partial<EgressPolicy>) => {
      const decision = decide({ offline: false, allowedPrivate: [], privateFor: {}, hosts: { notify: [place] }, ...policy }, { purpose: "notify", user: "u", host: "push.example.org", port: 443 }, ["192.168.1.9"]);
      if (decision.allowed) throw new Error("It was not refused.");
      return new Error(decision.reason);
    };
    expect(await said(refusal({}))).toBe("This address leads into your home network. An administrator has to tick that for this host under What notifications may use.");
    expect(await said(refusal({ hosts: {} }))).toBe(`${place} is not on the administrator's list for notifications. Ask them to add it.`);
    expect(await said(refusal({ offline: true }))).toBe("Offline mode is on.");
  });

  it("tells a certificate that is not valid from a server that is not there, and repeats nothing of the error", async () => {
    const failure = (code: string) => Object.assign(new Error(`${code} at https://push.example.org/${secret}`), { code });
    for (const code of ["CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", "ERR_TLS_CERT_ALTNAME_INVALID", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY"]) {
      expect(await said(failure(code)), code).toBe(`It did not work: the server at ${place} has no valid certificate.`);
    }
    for (const code of ["ECONNREFUSED", "ECONNRESET", "ENOTFOUND"]) expect(await said(failure(code)), code).toBe(`It did not work: the server at ${place} cannot be reached.`);
  });
});
