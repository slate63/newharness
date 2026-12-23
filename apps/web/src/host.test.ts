import type { ServerInfo } from "@newharness/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeNotice, notify, prepareNotifications } from "./host.ts";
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

  /** Each one closes as in a browser, which tells the page of it. */
  const closing = () => {
    const shown: { title: string; tag: string | undefined; closed: boolean }[] = [];
    const browser = browserWith(class extends EventTarget {
      readonly entry;
      constructor(title: string, options?: NotificationOptions) {
        super();
        this.entry = { title, tag: options?.tag, closed: false };
        shown.push(this.entry);
      }
      close() { this.entry.closed = true; this.dispatchEvent(new Event("close")); }
    });
    return { ...browser, shown };
  };
  it("is taken back by its tag, and the others stay", () => {
    const { shown } = closing();
    notify("Kitchen plan", "The reply is ready.", vi.fn(), "kitchen");
    notify("Garden", "The reply is ready.", vi.fn(), "garden");
    notify("Kitchen plan", "It needs your decision.", vi.fn(), "kitchen");
    closeNotice("kitchen");
    closeNotice("unknown");
    expect(shown.map(({ tag, closed }) => [tag, closed])).toEqual([["kitchen", false], ["garden", false], ["kitchen", true]]);
  });

  it("is not switched on where the browser cannot make one, and says which reason it is", async () => {
    browserWith(class { constructor() { throw new TypeError("Illegal constructor."); } });
    Object.assign(window, { isSecureContext: true });
    Object.assign(Notification, { requestPermission: async () => "granted" });
    expect(await prepareNotifications()).toBe("This browser shows notifications only for an installed app.");
    Object.assign(window, { isSecureContext: false });
    expect(await prepareNotifications()).toMatch(/^This address has no certificate, so browsers do not allow notifications\./);
    vi.stubGlobal("window", { isSecureContext: true });
    expect(await prepareNotifications()).toBe("This browser shows notifications only for an installed app.");
  });
});
