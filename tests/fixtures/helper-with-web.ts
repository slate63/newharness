/** Starts the network helper as `packages/nethelper/src/main.ts` does, with the pretended web of `fake-web.ts` in place of the internet. */
import { chmodSync, readFileSync, rmSync } from "node:fs";
import { isIP } from "node:net";
import { createControlServer } from "../../packages/nethelper/src/control.ts";
import { createDatabaseServer } from "../../packages/nethelper/src/database.ts";
import { connectFirst, createEgressServer } from "../../packages/nethelper/src/egress.ts";
import { createHomeIngress } from "../../packages/nethelper/src/home-ingress.ts";
import { createIngressServer } from "../../packages/nethelper/src/ingress.ts";
import { type FakeWebPlace, lookUp } from "./fake-web.ts";

const config = JSON.parse(process.env.NH_HELPER_CONFIG ?? "{}") as {
  runDir: string; port: number; bind: string; hosts: string[]; homeNetwork: boolean; trustedProxies: string[]; certFile?: string; keyFile?: string; database?: { host: string; port: number };
};
const web = JSON.parse(process.env.NH_FAKE_WEB ?? "") as FakeWebPlace;
const path = (name: string) => `${config.runDir}/${name}`;
const here = (address: string) => address.startsWith("127.") || address === "::1";

const home = config.homeNetwork ? createHomeIngress({ coreSocket: path("core.sock"), hosts: config.hosts }) : undefined;
const resolve = async (host: string) => (isIP(host) ? [host] : lookUp(web.folder, host) ?? (host === "localhost" ? ["127.0.0.1"] : []));
const control = createControlServer({ resolve, ...(home ? { useAddress: home.use } : {}) });
const egress = createEgressServer({
  policy: control.policy, record: control.record,
  resolve,
  // The scripted model really is on this computer. Every other address belongs to the pretended web, so nothing leaves the computer.
  dial: (addresses, port) => (addresses.every(here) ? connectFirst(addresses, port) : connectFirst(["127.0.0.1"], web.port)),
});
const database = config.database ? [["database.sock", createDatabaseServer(config.database, control.record, (line) => console.error(line))] as const] : [];
for (const [name, server] of [["control.sock", control.server], ["egress.sock", egress], ...database] as const) {
  rmSync(path(name), { force: true });
  server.listen(path(name), () => chmodSync(path(name), 0o600));
}
const ingress = home?.server ?? createIngressServer({
  coreSocket: path("core.sock"), hosts: config.hosts, trustedProxies: config.trustedProxies,
  ...(config.certFile && config.keyFile ? { tls: { cert: readFileSync(config.certFile, "utf8"), key: readFileSync(config.keyFile, "utf8") } } : {}),
});
ingress.listen(config.port, config.bind);
process.on("SIGTERM", () => process.exit(0));
