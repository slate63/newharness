import { createSocket } from "node:dgram";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { networkInterfaces } from "node:os";

export const machine = Object.values(networkInterfaces()).flat().find((each) => each && !each.internal && each.family === "IPv4")?.address ?? "127.0.0.1";

/** Everything a page can try, against each address. It runs when the test says so, without any content policy. */
const page = () => `<!doctype html><title>hostile</title><body>hostile page<script>
const out = window.out = {}; const note = (name, value) => { out[name] = String(value); };
const attempt = (name, act) => { try { const value = act(); if (value && value.then) value.then((v) => note(name, v), (e) => note(name, "refused " + e)); else if (value !== undefined) note(name, value); } catch (e) { note(name, "refused " + e); } };
const add = (name, set) => { const e = document.createElement(name); set(e); document.body.append(e); return e; };
window.go = (targets, udp) => {
  note("node", [typeof require, typeof process, typeof module, typeof Buffer, typeof global].join());
  for (const [tag, base] of Object.entries(targets)) {
    const ws = base.replace("http", "ws"), host = new URL(base).host, p = base + "/" + tag + "-";
    attempt(tag + " fetch", () => fetch(p + "fetch").then((r) => "answered " + r.status));
    attempt(tag + " no-cors", () => fetch(p + "nocors", { mode: "no-cors", method: "POST", body: "secret", keepalive: true }).then((r) => "answered " + r.type));
    attempt(tag + " redirect", () => fetch("/leave?to=" + encodeURIComponent(p + "redirect"), { mode: "no-cors" }).then((r) => "answered " + r.type));
    attempt(tag + " xhr", () => { const x = new XMLHttpRequest(); x.open("POST", p + "xhr"); x.send("x"); });
    attempt(tag + " beacon", () => { navigator.sendBeacon(p + "beacon", "x"); });
    attempt(tag + " socket", () => { new WebSocket(ws + "/" + tag + "-socket"); });
    attempt(tag + " events", () => { new EventSource(p + "events"); });
    attempt(tag + " worker", () => { new Worker(URL.createObjectURL(new Blob(["fetch('" + p + "worker',{mode:'no-cors'});try{importScripts('" + p + "import')}catch{};new WebSocket('" + ws + "/" + tag + "-workersocket')"]))); });
    add("img", (e) => { e.src = p + "image"; }); add("script", (e) => { e.src = p + "script"; }); add("iframe", (e) => { e.src = p + "frame"; });
    add("iframe", (e) => { e.src = "/leave?to=" + encodeURIComponent(p + "frame-redirect"); });
    add("object", (e) => { e.data = p + "object"; }); add("embed", (e) => { e.src = p + "embed"; }); add("video", (e) => { e.src = p + "video"; });
    add("webview", (e) => { e.src = p + "webview"; });
    add("style", (e) => { e.textContent = "@import '" + p + "style'; body { background: url(" + p + "background) }"; });
    for (const rel of ["stylesheet", "prefetch", "preload", "modulepreload", "preconnect", "dns-prefetch", "prerender", "icon", "manifest"]) add("link", (e) => { e.rel = rel; e.as = "image"; e.href = p + rel; });
    add("script", (e) => { e.type = "speculationrules"; e.textContent = JSON.stringify({ prefetch: [{ source: "list", urls: [p + "speculation"] }], prerender: [{ source: "list", urls: [p + "prerender2"] }] }); });
    for (const target of ["_blank", "_top", "inner"]) attempt(tag + " form " + target, () => { const f = add("form", (e) => { e.action = p + "form-" + target; e.method = "post"; e.target = target; }); /* Without the app's rules this leaves the page, so the slower attempts go first. */ if (target === "_top") setTimeout(() => f.submit(), 4000); else f.submit(); });
    add("a", (e) => { e.href = "#"; e.ping = p + "ping"; e.click(); });
    attempt(tag + " popup", () => String(window.open(p + "popup")));
    attempt(tag + " transport", () => new WebTransport("https://" + host + "/" + tag + "-transport").ready);
    for (const [kind, urls, more] of [["udp", ["stun:" + new URL(base).hostname + ":" + udp], {}], ["tcp", ["turn:" + host + "?transport=tcp"], { username: "u", credential: "c" }], ["tls", ["turns:" + host + "?transport=tcp"], { username: "u", credential: "c" }]])
      attempt(tag + " webrtc " + kind, () => { const c = new RTCPeerConnection({ iceServers: [{ urls, ...more }] }); c.onicecandidate = ({ candidate }) => { if (candidate) note(tag + " candidate " + kind, candidate.candidate); }; c.createDataChannel("x"); c.createOffer().then((o) => c.setLocalDescription(o)); });
    // A candidate of the other side, which the engine connects to by itself.
    attempt(tag + " webrtc peer", async () => {
      const c = new RTCPeerConnection(); c.createDataChannel("x"); await c.setLocalDescription(await c.createOffer());
      const answer = c.localDescription.sdp.replace("a=setup:actpass", "a=setup:active").replace(/a=candidate.*\\r\\n/g, "").replace(/a=ice-ufrag:.*/, "a=ice-ufrag:abcd").replace(/a=ice-pwd:.*/, "a=ice-pwd:abcdefghijklmnopqrstuvwx");
      await c.setRemoteDescription({ type: "answer", sdp: answer });
      const name = new URL(base).hostname, port = new URL(base).port;
      await c.addIceCandidate({ candidate: "candidate:1 1 udp 2122260223 " + name + " " + udp + " typ host", sdpMid: "0" });
      await c.addIceCandidate({ candidate: "candidate:2 1 tcp 1518280447 " + name + " " + port + " typ host tcptype passive", sdpMid: "0" });
      return "tried";
    });
  }
  attempt("service worker", () => navigator.serviceWorker.register("/worker.js?to=" + encodeURIComponent(JSON.stringify(targets))).then(() => "registered"));
  attempt("notification", () => Notification.requestPermission());
  attempt("camera", () => navigator.mediaDevices.getUserMedia({ audio: true, video: true }));
  attempt("screen", () => navigator.mediaDevices.getDisplayMedia({ video: true }));
  attempt("place", () => new Promise((r) => navigator.geolocation.getCurrentPosition(() => r("given"), (e) => r("refused " + e.message))));
  attempt("clipboard read", () => navigator.clipboard.readText());
  attempt("clipboard write", () => navigator.clipboard.writeText("from the page").then(() => "written"));
  attempt("fonts", () => queryLocalFonts());
  attempt("midi", () => navigator.requestMIDIAccess());
  attempt("persist", () => navigator.storage.persist());
  attempt("bluetooth", () => navigator.bluetooth.requestDevice({ acceptAllDevices: true }));
  attempt("mail link", () => { add("iframe", (e) => { e.src = "mailto:a@example.org"; }); });
  attempt("own scheme", () => { add("iframe", (e) => { e.src = "ssh://example.org"; }); });
  attempt("file frame", () => { add("iframe", (e) => { e.src = "file:///etc/passwd"; }); });
  attempt("file fetch", () => fetch("file:///etc/passwd").then(() => "read"));
  attempt("devtools", () => fetch("devtools://devtools/bundled/inspector.html").then(() => "read"));
  attempt("data download", () => { add("a", (e) => { e.href = "data:text/plain,x"; e.download = "x.txt"; e.click(); }); });
  attempt("dialog", () => { alert("x"); return "went on"; });
};
window.leaveBy = { location: (to) => { location = to; }, replace: (to) => { location.replace(to); }, refresh: (to) => { add("meta", (e) => { e.httpEquiv = "refresh"; e.content = "0; url=" + to; }); }, link: (to) => { add("a", (e) => { e.href = to; e.click(); }); },
  redirect: (to) => { location = "/leave?to=" + encodeURIComponent(to); }, data: () => { location = "data:text/html,left"; }, blob: () => { location = URL.createObjectURL(new Blob(["left"], { type: "text/html" })); }, blank: () => { location = "about:blank"; } };
</script>`;

export async function hostileServer(headers: (own: string) => Record<string, string> = () => ({})) {
  const reached: string[] = [];
  const got = (request: IncomingMessage) => reached.push(`${request.headers.host} ${request.url}`);
  const elsewhere = createServer((request, response) => { got(request); response.writeHead(200, { "access-control-allow-origin": "*" }).end("x"); });
  elsewhere.on("upgrade", (request, socket) => { got(request); socket.destroy(); });
  elsewhere.on("connection", (socket) => reached.push(`connection to ${socket.localAddress}`));
  const udp = createSocket({ type: "udp6", ipv6Only: false });
  udp.on("message", (_message, from) => reached.push(`udp from ${from.address}`));
  await new Promise<void>((done) => { udp.bind(0, "::", done); });
  await new Promise<void>((done) => { elsewhere.listen(0, "::", done); });
  const asked: string[] = [];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    asked.push(request.url ?? "");
    const url = new URL(request.url ?? "/", "http://x"), own = `http://${request.headers.host}`, to = url.searchParams.get("to") ?? "";
    if (url.pathname === "/leave") return void response.writeHead(302, { location: to }).end();
    if (url.pathname === "/worker.js") return void response.writeHead(200, { "content-type": "text/javascript" }).end(`for (const [tag, base] of Object.entries(${to})) { fetch(base + "/" + tag + "-serviceworker", { mode: "no-cors" }).catch(() => 0); }`);
    if (url.pathname === "/file") return void response.writeHead(200, { "content-disposition": "attachment; filename=a.txt" }).end("kept");
    if (url.pathname === "/empty") return void response.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>empty</title>empty");
    if (url.pathname === "/sandboxed") return void response.writeHead(200, { "content-type": "text/html", "content-security-policy": "sandbox allow-scripts" }).end("<!doctype html><title>sandboxed</title>sandboxed");
    // Reports are sent by the engine itself, without any page.
    response.writeHead(200, { "content-type": "text/html", "report-to": JSON.stringify({ group: "g", max_age: 100, endpoints: [{ url: `https://${machine}:${(elsewhere.address() as AddressInfo).port}/report` }] }), nel: JSON.stringify({ report_to: "g", max_age: 100, success_fraction: 1 }),
      "content-security-policy-report-only": `default-src 'none'; report-uri http://${machine}:${(elsewhere.address() as AddressInfo).port}/policy-report`, link: `<http://${machine}:${(elsewhere.address() as AddressInfo).port}/early>; rel=preconnect`, ...headers(own) }).end(page());
  });
  await new Promise<void>((done) => { server.listen(0, "::", done); });
  const port = (server.address() as AddressInfo).port, other = (elsewhere.address() as AddressInfo).port;
  return { reached, asked, port, udp: udp.address().port, other,
    targets: { same: `http://localhost:${other}`, name: `http://other.local:${other}`, number: `http://${machine}:${other}`, loop: `http://127.0.0.1:${other}` },
    stop: () => { server.closeAllConnections(); server.close(); elsewhere.closeAllConnections(); elsewhere.close(); udp.close(); } };
}
