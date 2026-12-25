import { chmodSync, readFileSync, rmSync } from "node:fs";
import type { Server } from "node:net";
import { createControlServer } from "./control.ts";
import { createDatabaseServer } from "./database.ts";
import { createDialer } from "./dial.ts";
import { createEgressServer } from "./egress.ts";
import { openHolderLink, runnerPolicy } from "./holder-link.ts";
import { createHomeIngress } from "./home-ingress.ts";
import { createIngressServer } from "./ingress.ts";

type HelperConfig = {
  runDir: string; port: number; bind: string; hosts: string[]; homeNetwork: boolean; trustedProxies: string[]; certFile?: string; keyFile?: string;
  /** The external database, where there is one. */
  database?: { host: string; port: number };
};
/** On a runner: the server it was added to, and the private hosts that whoever runs this computer has listed. */
type RunnerConfig = { runDir: string; runner: { address: string; allowedPrivate: string[] } };
const config = JSON.parse(process.env.NH_HELPER_CONFIG ?? "{}") as HelperConfig | RunnerConfig;
const path = (name: string) => `${config.runDir}/${name}`;
const listen = (name: string, server: Server) => {
  rmSync(path(name), { force: true });
  server.listen(path(name), () => chmodSync(path(name), 0o600));
};

if ("runner" in config) helpRunner(config); else helpServer(config);

/** Listens nowhere but on private sockets. */
function helpRunner({ runner }: RunnerConfig): void {
  const control = createControlServer();
  listen("control.sock", control.server);
  listen("egress.sock", createEgressServer({ policy: () => runnerPolicy(runner, control.policy()), record: control.record }));
  const link = openHolderLink({ address: runner.address, socket: path("holder.sock"), dial: createDialer(path("egress.sock")), log: (line) => console.log(line) });
  process.on("SIGTERM", () => {
    // The holder tells the server that it leaves, and that has to get out.
    setTimeout(() => process.exit(0), 3000).unref();
    void link.close().then(() => setTimeout(() => process.exit(0), 200));
  });
}

function helpServer(config: HelperConfig): void {
  // Only on a home network can the address be set while the server runs.
  const home = config.homeNetwork ? createHomeIngress({ coreSocket: path("core.sock"), hosts: config.hosts }) : undefined;
  const control = createControlServer(home && { useAddress: home.use });
  const egress = createEgressServer({ policy: control.policy, record: control.record });
  const database = config.database ? [["database.sock", createDatabaseServer(config.database, control.record, (line) => console.error(line))] as const] : [];
  for (const [name, server] of [["control.sock", control.server], ["egress.sock", egress], ...database] as const) listen(name, server);
  const ingress = home?.server ?? createIngressServer({
    coreSocket: path("core.sock"), hosts: config.hosts, trustedProxies: config.trustedProxies,
    ...(config.certFile && config.keyFile
      ? { tls: { cert: readFileSync(config.certFile, "utf8"), key: readFileSync(config.keyFile, "utf8") } }
      : {}),
  });
  ingress.listen(config.port, config.bind, () => console.log(`Listening on port ${config.port}`));
  process.on("SIGTERM", () => process.exit(0));
}
