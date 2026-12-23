import { describe, expect, it } from "vitest";
import { assetsIn, isAsset, leftOver, ownCache, soonOr, whatToDo } from "./keep.ts";

const at = (path: string) => new URL(path, "https://nas.example:8080");

describe("what the worker answers", () => {
  it.each([
    ["/", "page"], ["/index.html", "page"], ["/?from=home", "page"], ["/#/c/c_1", "page"],
    ["/assets/index-D581xg6s.js", "asset"], ["/assets/KaTeX_Main-Bold-Cx986IdX.woff2", "asset"],
  ])("%s is one of the app's own files", (path, expected) => { expect(whatToDo(at(path), "GET")).toBe(expected); });

  it.each([
    "/api/session", "/api/protocol", "/api/picture?conversation=c_1&attachment=a_1", "/api/download/t_1", "/api/v1/openapi.json", "/api/v1/conversations",
    "/panel/p_1", "/panel-lib/viewer.js", "/panel-lib/assets/x.js", "/health", "/sw.js", "/share", "/certificate.crt",
    "/theme.js", "/icon.svg", "/manifest.webmanifest", "/assets", "/assets/", "/some/other/address",
    // What a browser makes of an address that climbs out of the folder, and one that hides it.
    "/assets/../api/session", "/assets/%2e%2e/api/session", "/assets/..%2fapi/session", "/assets/x.js?of=ada", "/api/assets/x.js", "//assets/x.js",
  ])("%s goes to the server untouched", (path) => { expect(whatToDo(at(path), "GET")).toBe("leave"); });

  it.each(["POST", "PUT", "DELETE", "HEAD"])("%s goes to the server untouched", (method) => {
    for (const path of ["/", "/index.html", "/assets/index-D581xg6s.js", "/api/upload"]) expect(whatToDo(at(path), method)).toBe("leave");
  });
});

it("takes what a phone shares, and nothing else that is sent", () => {
  expect(whatToDo(at("/share"), "POST")).toBe("share");
  for (const [method, path] of [["GET", "/share"], ["PUT", "/share"], ["POST", "/share/"], ["POST", "/shared"], ["POST", "/api/share"]] as const) expect(whatToDo(at(path), method), `${method} ${path}`).toBe("leave");
});

describe("what the worker keeps", () => {
  const answer = (type: string, init: ResponseInit = {}) => new Response(init.status === 204 ? null : "x", { ...init, headers: { "content-type": type } });
  it("only a whole answer that is a file of the app", () => {
    expect(isAsset(answer("text/javascript; charset=utf-8"))).toBe(true);
    expect(isAsset(answer("font/woff2"))).toBe(true);
    // The page of a proxy that asks who one is, a file that is gone, and a part of one.
    expect(isAsset(answer("text/html; charset=utf-8"))).toBe(false);
    expect(isAsset(answer("text/javascript", { status: 404 }))).toBe(false);
    expect(isAsset(answer("text/javascript", { status: 206 }))).toBe(false);
    expect(isAsset(new Response(new Uint8Array(1)))).toBe(false);
  });

  it("names the files a page starts with, and none for a page that is not the app's", () => {
    expect(assetsIn('<script src="/assets/theme-1.js"></script><script type="module" crossorigin src="/assets/index-2.js"></script><link rel="stylesheet" crossorigin href="/assets/index-3.css"><link rel="icon" href="/icon.svg">'))
      .toEqual(["/assets/theme-1.js", "/assets/index-2.js", "/assets/index-3.css"]);
    expect(assetsIn('<form action="/login"><script src="/static/login.js"></script></form>')).toEqual([]);
    expect(assetsIn('<a href="/assets/../api/session">x</a>')).toEqual([]);
  });

  it("the files of this version and of the one before, however often they changed", () => {
    const [a, b, c] = [ownCache("a"), ownCache("b"), ownCache("c")];
    expect(leftOver([a], a)).toEqual([]);
    expect(leftOver([a, b], b)).toEqual([]);
    expect(leftOver([a, b, c], c)).toEqual([a]);
    // Back to an older version.
    expect(leftOver([a, b], a)).toEqual([]);
    // What was shared outlasts a new version, for the page that is about to take it.
    expect(leftOver(["shared", a, b, c], c)).toEqual([a]);
    // The page's copy is no version. What this worker does not know came from another one.
    expect(leftOver(["page", a, b, "another", c], c)).toEqual([a, "another"]);
  });
});

it("waits for an answer only so long", async () => {
  expect(await soonOr(Promise.resolve("here"), 1000)).toBe("here");
  expect(await soonOr(new Promise(() => undefined), 5)).toBeUndefined();
  expect(await soonOr(Promise.reject(new Error("no network")), 1000)).toBeUndefined();
});
