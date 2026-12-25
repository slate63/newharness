import { keepsSecureCookies } from "./origin.ts";

/** Headers for the interface itself. It never runs model-written script and loads nothing from elsewhere. */
export function interfaceHeaders(input: { origin: string; panelOrigin: string }): Record<string, string> {
  const socket = input.origin.replace(/^http/, "ws");
  return {
    "content-security-policy": [
      "default-src 'none'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:",
      "font-src 'self'", "media-src 'self' blob:", `connect-src 'self' ${socket}`, `frame-src ${input.panelOrigin}/panel/ ${input.panelOrigin}/preview/`,
      "worker-src 'self' blob:", "manifest-src 'self'", "form-action 'self'", "base-uri 'none'", "frame-ancestors 'none'",
    ].join("; "),
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "cross-origin-opener-policy": "same-origin",
    "x-dns-prefetch-control": "off",
    // For dictating. Browsers give the microphone only to a safe address. The side panel's frames never get it.
    "permissions-policy": `camera=(), ${keepsSecureCookies(input.origin) ? "microphone=(self), on-device-speech-recognition=(self)" : "microphone=()"}, geolocation=(), payment=(), usb=(), serial=(), bluetooth=()`,
  };
}

/** The first Chromium release where `Connection-Allowlist` was shown to stop WebRTC; see decision record 0001. */
const firstProvenChromium = 161;

/**
 * Whether a model-written page may run its script in this browser. WebRTC ignores the content policy, and only
 * Chromium can be told to refuse it. Elsewhere the page is shown without script. A browser that lies about
 * itself only weakens its own user's protection.
 */
export function pageScriptsAllowed(userAgent: string): boolean {
  const version = /\bChrome\/(\d+)/.exec(userAgent)?.[1];
  return version !== undefined && Number(version) >= firstProvenChromium;
}

/** Headers for one side-panel item: an opaque origin, the bundled libraries, and no connection of any kind. */
export function panelHeaders(input: { origin: string; panelOrigin: string; scripts: "page" | "viewer" | "print" | "point" | "none" }): Record<string, string> {
  // "page": the model's own script. "viewer": only the app's viewer, which treats the item as data. "print": the viewer again, which may open the
  // print window. The same permission lets a script ask for a password with prompt(), so a model's script never gets it.
  // "point": a model's page whose script may not run, with the one file that says which part was tapped. The other files there are not for it.
  const scripts = {
    page: ["sandbox allow-scripts", `script-src 'unsafe-inline' 'unsafe-eval' ${input.panelOrigin}/panel-lib/`],
    viewer: ["sandbox allow-scripts", `script-src ${input.panelOrigin}/panel-lib/`],
    print: ["sandbox allow-scripts allow-modals", `script-src ${input.panelOrigin}/panel-lib/`],
    point: ["sandbox allow-scripts", `script-src ${input.panelOrigin}/panel-lib/point.js`],
    none: ["sandbox", "script-src 'none'"],
  }[input.scripts];
  return {
    "content-security-policy": [
      ...scripts, "default-src 'none'",
      `style-src 'unsafe-inline' ${input.panelOrigin}/panel-lib/`, "img-src data: blob:", `font-src data: ${input.panelOrigin}/panel-lib/`,
      "media-src data: blob:", "form-action 'none'", "base-uri 'none'", "webrtc 'block'", `frame-ancestors ${input.origin}`,
    ].join("; "),
    // The bundled libraries are the only thing a frame may fetch. This header also covers what the content policy misses.
    "connection-allowlist": `("${input.panelOrigin}/panel-lib/*"); webrtc=block`,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "x-dns-prefetch-control": "off",
    "cross-origin-resource-policy": "cross-origin",
    "cache-control": "no-store",
    "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()",
  };
}

/**
 * Headers for every answer below the address of one preview: an opaque origin that reaches its own address and the bundled libraries, and nothing else.
 * `scripts`: whether this browser may run the page's script. `forms`: whether the page may send forms, which only a program can answer.
 * `redirects=allow` is never set in the allowlist, because it would check only the first address of a chain.
 */
export function previewHeaders(input: { origin: string; panelOrigin: string; token: string; scripts: boolean; forms: boolean }): Record<string, string> {
  const own = `${input.panelOrigin}/preview/${input.token}/`;
  const socket = own.replace(/^http/, "ws");
  const library = `${input.panelOrigin}/panel-lib/`;
  const sandbox = ["sandbox", ...(input.scripts ? ["allow-scripts"] : []), ...(input.forms ? ["allow-forms"] : [])].join(" ");
  return {
    "content-security-policy": [
      sandbox, "default-src 'none'", input.scripts ? `script-src 'unsafe-inline' 'unsafe-eval' blob: data: ${own} ${library}` : "script-src 'none'", `style-src 'unsafe-inline' ${own}`,
      `img-src data: blob: ${own}`, `font-src data: ${own}`, `media-src data: blob: ${own}`, `connect-src ${own} ${socket}`, `worker-src blob: ${own}`, `form-action ${input.forms ? own : "'none'"}`,
      `base-uri ${own}`, "frame-src 'none'", "webrtc 'block'", `frame-ancestors ${input.origin}`,
    ].join("; "),
    // This header also covers what the content policy misses.
    "connection-allowlist": `("${own}*" "${socket}*" "${library}*"); webrtc=block`,
    "referrer-policy": "no-referrer",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "x-dns-prefetch-control": "off",
    "cross-origin-resource-policy": "cross-origin",
    // The page's origin is opaque, so to the browser every request of its own is one to another origin.
    "access-control-allow-origin": "*",
    "access-control-expose-headers": "*",
    "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()",
  };
}

/** The attribute the interface puts on the frame, on top of the header above. */
export const panelSandbox = "allow-scripts";
