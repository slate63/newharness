import type { SetupStatus } from "@newharness/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestError } from "../protocol-client.ts";
import { client } from "./session.ts";
import { dismissSetup, isDismissed, loadSetup, setup, stepsLeft } from "./setup.ts";

const status = (...states: SetupStatus["steps"][number]["state"][]): SetupStatus => ({ summary: "", steps: states.map((state) => ({ id: "project", title: "Make a project", state, where: "", tool: "" })) });

describe("the offer to set up with the assistant", () => {
  const stored = new Map<string, string>();
  beforeEach(() => {
    stored.clear();
    setup.set({ status: null, dismissed: "nowhere" });
    vi.stubGlobal("localStorage", { setItem: (key: string, value: string) => stored.set(key, value) });
  });
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it("counts only what this person could still do", () => {
    expect(stepsLeft(status("done", "todo", "optional", "not-yours"))).toBe(2);
    expect(stepsLeft(status("done", "not-yours"))).toBe(0);
    expect(stepsLeft(null)).toBe(0);
    // The server never learns that a backup was made.
    expect(stepsLeft({ summary: "", steps: [{ id: "backup", title: "Plan a backup", state: "optional", where: "", tool: "guide" }] })).toBe(0);
  });
  it("has nothing to offer when the server does not know the request", async () => {
    vi.spyOn(client, "request").mockResolvedValueOnce(status("todo")).mockRejectedValueOnce(new RequestError("not-found", "This server has no such request."));
    await loadSetup();
    expect(stepsLeft(setup.get().status)).toBe(1);
    await loadSetup();
    expect(setup.get().status).toBeNull();
  });
  it("stays in Settings when closed on the first screen, and goes from both when closed in Settings", () => {
    const shown = () => (["start", "settings"] as const).filter((place) => !isDismissed(place, setup.get().dismissed));
    expect(shown()).toEqual(["start", "settings"]);
    dismissSetup("start");
    expect(shown()).toEqual(["settings"]);
    dismissSetup("settings");
    expect(shown()).toEqual([]);
    expect([...stored]).toEqual([["newharness.setup-dismissed", "everywhere"]]);
  });
  it("remembers where it was closed when the page is loaded again", async () => {
    vi.stubGlobal("localStorage", { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) });
    const loadedAgain = async () => { vi.resetModules(); return (await import("./setup.ts")).setup.get().dismissed; };
    expect(await loadedAgain()).toBe("nowhere");
    dismissSetup("start");
    expect(await loadedAgain()).toBe("start");
    dismissSetup("settings");
    expect(await loadedAgain()).toBe("everywhere");
    stored.set("newharness.setup-dismissed", "something else");
    expect(await loadedAgain()).toBe("nowhere");
  });
});
