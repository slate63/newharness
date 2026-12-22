import { request } from "node:http";
import type { Socket } from "node:net";
import type { Purpose } from "./policy.ts";

export type Dialer = (target: { host: string; port: number; purpose: Purpose; user: string }) => Promise<Socket>;

/** The client side of the egress proxy, used by the core. It opens no network connection of its own. */
export function createDialer(socketPath: string): Dialer {
  return ({ host, port, purpose, user }) =>
    new Promise((resolve, reject) => {
      const authority = host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
      const attempt = request({
        socketPath, method: "CONNECT", path: authority, headers: { "x-nh-purpose": purpose, "x-nh-user": user },
      });
      attempt.once("connect", (response, socket, head) => {
        if (response.statusCode === 200) {
          if (head.length) socket.unshift(head);
          resolve(socket);
          return;
        }
        socket.destroy();
        reject(new Error(decodeURIComponent(String(response.headers["x-nh-reason"] ?? "connection refused"))));
      });
      attempt.once("error", reject);
      attempt.end();
    });
}
