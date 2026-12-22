import { Socket } from "node:net";

/** A connection to another process of this server over its private socket, for a client library that wants to open its own by host and port. */
export function privateStream(path: string): Socket {
  const socket = new Socket();
  const connect = socket.connect.bind(socket) as (path: string) => Socket;
  socket.connect = (() => connect(path)) as Socket["connect"];
  return socket;
}
