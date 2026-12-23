import { chmodSync, readFileSync, rmSync } from "node:fs";
import { createControlServer } from "./control.ts";
import { createDatabaseServer } from "./database.ts";
import { createEgressServer } from "./egress.ts";
import { createHomeIngress } from "./home-ingress.ts";
import { createIngressServer } from "./ingress.ts";

type HelperConfig = {
  runDir: string; port: number; bind: string; hosts: string[]; homeNetwork: boolean; trustedProxies: string[]; certFile?: string; keyFile?: string;
  /** The external database, where there is one. */
  database?: { host: string; port: number };
};
const config = JSON.parse(process.env.NH_HELPER_CONFIG ?? "{}") as HelperConfig;
const path = (name: string) => `${config.runDir}/${name}`;

// Only on a home network can the address be set while the server runs.
const home = config.homeNetwork ? createHomeIngress({ coreSocket: path("core.sock"), hosts: config.hosts }) : undefined;
const control = createControlServer(home && { useAddress: home.use });
const egress = createEgressServer({ policy: control.policy, record: control.record });
const database = config.database ? [["database.sock", createDatabaseServer(config.database, control.record, (line) => console.error(line))] as const] : [];
for (const [name, server] of [["control.sock", control.server], ["egress.sock", egress], ...database] as const) {
  rmSync(path(name), { force: true });
  server.listen(path(name), () => chmodSync(path(name), 0o600));
}
const ingress = home?.server ?? createIngressServer({
  coreSocket: path("core.sock"), hosts: config.hosts, trustedProxies: config.trustedProxies,
  ...(config.certFile && config.keyFile
    ? { tls: { cert: readFileSync(config.certFile, "utf8"), key: readFileSync(config.keyFile, "utf8") } }
    : {}),
});
ingress.listen(config.port, config.bind, () => console.log(`Listening on port ${config.port}`));
process.on("SIGTERM", () => process.exit(0));
