import { writeFileSync } from "node:fs";
import { startTestServer } from "../fixtures/server.ts";
import { hostileServer } from "./hostile.ts";
// The servers for the capture of packets. They run outside the network that is listened to.
const server = await startTestServer({ env: { NH_BIND: "0.0.0.0" } }), hostile = await hostileServer();
const tell = () => writeFileSync(process.argv[2] ?? "", JSON.stringify({ port: server.port, code: server.setupCode(), hostile: hostile.port, other: hostile.other, udp: hostile.udp }));
tell();
setInterval(tell, 1000);
