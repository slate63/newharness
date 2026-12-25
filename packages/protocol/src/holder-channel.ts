import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, type KeyObject, randomBytes, sign, verify } from "node:crypto";
import type { z } from "zod";
import { type DeviceKind, HolderHello, HolderProof, holderVersion, ServerHello } from "./holder.ts";
import { words } from "./key-words.ts";

/**
 * The encrypted channel between the server and a computer that was added to it. A server at home often has no certificate, and a forged call would change files,
 * so each side proves its key at every connection and everything after the greetings is encrypted, inside the WebSocket and whatever lies around that.
 *
 * This file opens nothing. It works on whatever carries frames.
 */
export type KeyPair = { key: string; private: string };
export type Channel = {
  send(message: unknown): void;
  sendData(stream: number, bytes: Uint8Array): void;
  /** Undefined for a part of a message whose rest follows. Whatever does not open, or is out of order, throws, and the channel is over: close the connection then. */
  receive(frame: Uint8Array): { message: unknown } | { stream: number; bytes: Uint8Array } | undefined;
  close(): void;
};
export type Wire = { send(frame: string | Uint8Array): void; next(): Promise<string | Uint8Array> };
/** What is new for each connection. Only the check against fixed frames gives its own. */
export type Fresh = { ephemeral: KeyPair; nonce: string };

/** The connection cannot go on. The words are for a log, and hold nothing that the other side sent. */
export class ChannelError extends Error {}
/** The server at this address is not the one that this computer was added to. Nothing was sent to it but a greeting. */
export class WrongServer extends ChannelError {}

export const largestGreeting = 4096;
export const largestMessage = 4 * 1024 * 1024;
/** The content of a frame. The frame is 16 bytes longer. */
export const largestFrame = 1024 * 1024;
const kinds = { message: 0, data: 1, part: 2 } as const;
const tagLength = 16;
const directions = { toServer: "newharness holder 1 to-server", toHolder: "newharness holder 1 to-holder" } as const;
type Direction = keyof typeof directions;

const curves = { Ed25519: "ed25519", X25519: "x25519" } as const;
type Curve = keyof typeof curves;
function makePair(curve: Curve): KeyPair {
  // The two calls differ only in the name, but their types allow no name that is either.
  const { privateKey } = curve === "Ed25519" ? generateKeyPairSync("ed25519") : generateKeyPairSync("x25519");
  const { x, d } = privateKey.export({ format: "jwk" });
  if (!x || !d) throw new ChannelError("A key could not be made.");
  return { key: x, private: d };
}
const publicOf = (curve: Curve, key: string): KeyObject => createPublicKey({ key: { kty: "OKP", crv: curve, x: key }, format: "jwk" });
const privateOf = (curve: Curve, pair: KeyPair): KeyObject => createPrivateKey({ key: { kty: "OKP", crv: curve, x: pair.key, d: pair.private }, format: "jwk" });

/** The key that a computer or the server is known by. The private part never leaves the machine it was made on. */
export const makeIdentity = (): KeyPair => makePair("Ed25519");
const makeFresh = (): Fresh => ({ ephemeral: makePair("X25519"), nonce: randomBytes(32).toString("base64url") });

const sha256 = (data: string | Uint8Array): Buffer => createHash("sha256").update(data).digest();

/** Six words that stand for a key, so that a person can compare it on two screens: the first 66 bits of its SHA-256, 11 for each word. */
export function keyWords(key: string): string {
  const hash = sha256(Buffer.from(key, "base64url"));
  const bits = (hash.readBigUInt64BE(0) << 2n) | BigInt(hash.readUInt8(8) >> 6);
  return Array.from({ length: 6 }, (_, index) => words[Number((bits >> BigInt(55 - 11 * index)) & 2047n)]).join(" ");
}

const signed = (who: "server" | "device", h1: string, h2: string): Buffer => Buffer.concat([Buffer.from(`newharness holder 1 ${who}\n`), sha256(h1), sha256(h2)]);
/** What the server signs of its greeting: all fields but the signature, in one order that both sides write in the same way. */
const unsigned = ({ version, key, ephemeral, nonce }: Pick<ServerHello, "version" | "key" | "ephemeral" | "nonce">): string =>
  JSON.stringify({ type: "hello", version: { major: version.major, minor: version.minor }, key, ephemeral, nonce });

async function greeting<Shape extends z.ZodType>(wire: Wire, shape: Shape): Promise<{ text: string; value: z.infer<Shape> }> {
  const text = await wire.next();
  if (typeof text !== "string" || Buffer.byteLength(text) > largestGreeting) throw new ChannelError("The other side did not greet as expected.");
  let json: unknown;
  try { json = JSON.parse(text); } catch { throw new ChannelError("The other side did not greet as expected."); }
  const { data, success } = shape.safeParse(json);
  if (!success) throw new ChannelError("The other side did not greet as expected.");
  return { text, value: data };
}

const signWith = (own: KeyPair, data: Buffer): string => sign(null, data, privateOf("Ed25519", own)).toString("base64url");
function proven(key: string, data: Buffer, signature: string): boolean {
  try { return verify(null, data, publicOf("Ed25519", key), Buffer.from(signature, "base64url")); } catch { return false; }
}

function openChannel(wire: Wire, own: KeyPair, other: string, h1: string, h2: string, sends: Direction): Channel {
  let secret: Buffer;
  // Some keys lead to the same secret whatever the other key is. Most versions of OpenSSL refuse them by themselves.
  try { secret = diffieHellman({ privateKey: privateOf("X25519", own), publicKey: publicOf("X25519", other) }); }
  catch { throw new ChannelError("The other side sent a key that cannot be used."); }
  if (secret.every((byte) => byte === 0)) throw new ChannelError("The other side sent a key that cannot be used.");
  const salt = sha256(h1 + h2);
  const keyFor = (direction: Direction): Buffer => Buffer.from(hkdfSync("sha256", secret, salt, directions[direction], 32));
  const receives: Direction = sends === "toServer" ? "toHolder" : "toServer";
  const [sendKey, receiveKey] = [keyFor(sends), keyFor(receives)];
  secret.fill(0);

  let open = true, sent = 0, received = 0;
  let parts: Buffer[] = [], partBytes = 0;
  const nonceOf = (number: number): Buffer => {
    const nonce = Buffer.alloc(12);
    nonce.writeBigUInt64BE(BigInt(number), 4);
    return nonce;
  };
  const close = (): void => { open = false; sendKey.fill(0); receiveKey.fill(0); parts = []; partBytes = 0; };
  const seal = (kind: number, ...content: Uint8Array[]): Buffer => {
    if (!open) throw new ChannelError("The connection is closed.");
    const cipher = createCipheriv("aes-256-gcm", sendKey, nonceOf(sent++));
    cipher.setAAD(Buffer.from(directions[sends]));
    return Buffer.concat([cipher.update(Uint8Array.of(kind)), ...content.map((piece) => cipher.update(piece)), cipher.final(), cipher.getAuthTag()]);
  };
  const unseal = (frame: Uint8Array): Buffer => {
    const bytes = Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength);
    // One byte of content is the least: it says what the rest is.
    if (bytes.length <= tagLength || bytes.length > largestFrame + tagLength) throw new ChannelError("A frame has a wrong size.");
    const decipher = createDecipheriv("aes-256-gcm", receiveKey, nonceOf(received++), { authTagLength: tagLength });
    decipher.setAAD(Buffer.from(directions[receives]));
    decipher.setAuthTag(bytes.subarray(-tagLength));
    try { return Buffer.concat([decipher.update(bytes.subarray(0, -tagLength)), decipher.final()]); }
    catch { throw new ChannelError("A frame did not open."); }
  };
  const read = (frame: Uint8Array): ReturnType<Channel["receive"]> => {
    if (!open) throw new ChannelError("The connection is closed.");
    const content = unseal(frame);
    const kind = content[0], rest = content.subarray(1);
    if (kind === kinds.data) {
      if (parts.length > 0 || rest.length < 4) throw new ChannelError("A frame came out of order.");
      return { stream: rest.readUInt32BE(0), bytes: rest.subarray(4) };
    }
    if (kind !== kinds.message && kind !== kinds.part) throw new ChannelError("A frame is of an unknown kind.");
    if (kind === kinds.part && rest.length === 0) throw new ChannelError("A part of a message is empty.");
    partBytes += rest.length;
    if (partBytes > largestMessage) throw new ChannelError("A message is too large.");
    parts.push(rest);
    if (kind === kinds.part) return undefined;
    const text = Buffer.concat(parts).toString("utf8");
    parts = [];
    partBytes = 0;
    try { return { message: JSON.parse(text) as unknown }; } catch { throw new ChannelError("A message cannot be read."); }
  };

  return {
    close,
    send: (message) => {
      const bytes = Buffer.from(JSON.stringify(message ?? null));
      // Said before anything is sent, so that one message too many does not end the connection.
      if (bytes.length > largestMessage) throw new ChannelError("A message is too large.");
      const most = largestFrame - 1;
      let start = 0;
      for (; bytes.length - start > most; start += most) wire.send(seal(kinds.part, bytes.subarray(start, start + most)));
      wire.send(seal(kinds.message, bytes.subarray(start)));
    },
    sendData: (stream, bytes) => {
      const most = largestFrame - 5;
      const number = Buffer.alloc(4);
      number.writeUInt32BE(stream);
      for (let start = 0; start === 0 || start < bytes.length; start += most) wire.send(seal(kinds.data, number, bytes.subarray(start, start + most)));
    },
    receive: (frame) => {
      try { return read(frame); } catch (error) { close(); throw error; }
    },
  };
}

/**
 * The computer's side. `serverKey` is the one from the join text, and nothing but the first greeting is sent to a server that does not prove it.
 * The main versions are not compared here: a server of another one says in the channel which side is to be updated.
 */
export async function greetAsHolder(wire: Wire, own: { identity: KeyPair; kind: DeviceKind; joining: boolean }, serverKey: string, { ephemeral, nonce }: Fresh = makeFresh()): Promise<Channel> {
  const { major, minor } = holderVersion;
  const h1 = JSON.stringify({ type: "hello", version: { major, minor }, kind: own.kind, key: own.identity.key, ephemeral: ephemeral.key, nonce, joining: own.joining } satisfies HolderHello);
  wire.send(h1);
  const { value: hello } = await greeting(wire, ServerHello);
  if (hello.key !== serverKey) throw new WrongServer("The server has another key than the one this computer was added to.");
  const h2 = unsigned(hello);
  if (!proven(serverKey, signed("server", h1, h2), hello.signature)) throw new ChannelError("The server did not prove its key.");
  const channel = openChannel(wire, ephemeral, hello.ephemeral, h1, h2, "toServer");
  wire.send(JSON.stringify({ type: "proof", signature: signWith(own.identity, signed("device", h1, h2)) } satisfies HolderProof));
  return channel;
}

/** The server's side. When it returns, the computer has proved the key in `hello`; whether that key belongs to anybody is for the caller to ask, and so are the time and the versions. */
export async function greetAsServer(wire: Wire, own: KeyPair, { ephemeral, nonce }: Fresh = makeFresh()): Promise<{ channel: Channel; hello: HolderHello }> {
  const { text: h1, value: hello } = await greeting(wire, HolderHello);
  const answer = { version: holderVersion, key: own.key, ephemeral: ephemeral.key, nonce };
  const h2 = unsigned(answer);
  wire.send(JSON.stringify({ type: "hello", ...answer, signature: signWith(own, signed("server", h1, h2)) } satisfies ServerHello));
  const { value: proof } = await greeting(wire, HolderProof);
  if (!proven(hello.key, signed("device", h1, h2), proof.signature)) throw new ChannelError("The computer did not prove its key.");
  return { channel: openChannel(wire, ephemeral, hello.ephemeral, h1, h2, "toHolder"), hello };
}
