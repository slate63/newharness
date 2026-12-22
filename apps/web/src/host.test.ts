import type { ServerInfo } from "@newharness/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { notify } from "./host.ts";
import { serverInfo } from "./state/server-info.ts";

const hostFunctions: ServerInfo["hostFunctions"] = [{ name: "notify", available: true, via: "browser", reason: "" }];

/** Puts a browser in place whose notifications are allowed and built by the given class. */
function browserWith(Notification: new (title: string, options?: NotificationOptions) => object): { focus: ReturnType<typeof vi.fn> } {
  const focus = vi.fn();
  const allowed = Object.assign(Notification, { permission: "granted" });
  vi.stubGlobal("Notification", allowed);
  vi.stubGlobal("window", { Notification: allowed, focus });
  return { focus };
}

describe("a notification of the browser", () => {
  beforeEach(() => serverInfo.set({ info: { hostFunctions } as ServerInfo, networkActive: false }));
  afterEach(() => {
    vi.unstubAllGlobals();
    serverInfo.set({ info: null, networkActive: false });
  });

  it("is left to the page when the browser throws, as Chrome on Android does", () => {
    const built = vi.fn();
    browserWith(class {
      constructor() {
        built();
        throw new TypeError("Illegal constructor. Use ServiceWorkerRegistration.showNotification() instead.");
      }
    });
    const onClick = vi.fn();
    expect(notify("Kitchen plan", "The reply is ready.", onClick)).toBe(false);
    expect(built).toHaveBeenCalledOnce();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("is shown by a browser that can, and a click on it goes where it belongs once", () => {
    const shown: { title: string; options: NotificationOptions | undefined; target: EventTarget }[] = [];
    const close = vi.fn();
    const { focus } = browserWith(class extends EventTarget {
      close = close;
      constructor(title: string, options?: NotificationOptions) {
        super();
        shown.push({ title, options, target: this });
      }
    });
    const onClick = vi.fn();
    expect(notify("Kitchen plan", "The reply is ready.", onClick)).toBe(true);
    expect(shown).toMatchObject([{ title: "Kitchen plan", options: { body: "The reply is ready." } }]);
    expect(onClick).not.toHaveBeenCalled();
    shown[0]?.target.dispatchEvent(new Event("click"));
    expect(onClick).toHaveBeenCalledOnce();
    expect(focus).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
  });
});
