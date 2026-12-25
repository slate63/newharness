/** TEMPORARY. Inside the server's container: makes the first account and prints the command that the dialog would show. */
import { networkInterfaces } from "node:os";
const address = Object.values(networkInterfaces()).flat().find((each) => each && each.family === "IPv4" && !each.internal)?.address;
const origin = `http://${address}:8080`, password = "correct horse battery";
const signedIn = await fetch(`${origin}/api/setup`, { method: "POST", headers: { origin, "x-nh-request": "1" }, body: JSON.stringify({ code: process.env.SETUP_CODE, username: "ada", password }) });
const cookie = signedIn.headers.getSetCookie()[0]?.split(";")[0];
if (!cookie) throw new Error(await signedIn.text());
const NodeSocket = WebSocket as unknown as new (address: string, options: { headers: Record<string, string> }) => WebSocket;
const socket = new NodeSocket(`ws://${address}:8080/api/protocol`, { headers: { cookie, origin } });
socket.addEventListener("message", ({ data }) => {
  const answer = JSON.parse(String(data));
  if (answer.hello) socket.send(JSON.stringify({ id: 1, method: "devices.pair", params: { kind: "runner" }, confirm: { password } }));
  if (answer.id === 1) { console.log(answer.result.command); process.exit(0); }
});
