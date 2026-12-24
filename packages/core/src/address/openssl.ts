import { spawn } from "node:child_process";
import type { KeyObject } from "node:crypto";

const longest = 30_000, mostOutput = 1024 * 1024, mostTries = 3;

/** Whether a certificate can be asked for in this name: small letters, with `*.` at most in front. Nothing in it can mean something to `openssl`. */
export const isCertifiable = (name: string): boolean => name.length <= 253 && /^(\*\.)?([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name);

/** What the program said, without anything that could be a piece of a key. */
const said = (text: string) => text.slice(0, 2000).replace(/[A-Za-z0-9+/=_-]{40,}/g, "…").replace(/\s+/g, " ").trim().slice(0, 500);

/**
 * Runs `openssl` and gives back what it wrote. A key goes in as `input` and is read with `/dev/stdin` as its file, because arguments and files can be
 * seen by other programs. `cat` stands in between because Node hands a program a socket, and Linux opens `/dev/stdin` only when it is a pipe.
 */
export async function runOpenssl(args: readonly string[], input: string | Buffer): Promise<Buffer> {
  for (let tries = 1; ; tries++) {
    try { return await runOnce(args, input); } catch (error) {
      // About once in a thousand runs under load the system does not let version 3 open its own input. Nothing was read or made then.
      if (tries === mostTries || !/Could not open .*\/dev\/stdin/.test((error as Error).message)) throw error;
    }
  }
}
function runOnce(args: readonly string[], input: string | Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const { PATH = "", LD_PRELOAD } = process.env;
    // LD_PRELOAD is how the container keeps other programs from reading the memory of this one. A group of its own, so that all three end together.
    const child = spawn("/bin/sh", ["-c", 'cat | openssl "$@"', "sh", ...args], { env: { PATH, ...(LD_PRELOAD && { LD_PRELOAD }) }, stdio: ["pipe", "pipe", "pipe"], detached: true });
    const output: Buffer[] = [];
    let size = 0, errors = "", problem = "";
    const stop = (why: string) => {
      problem ||= why;
      try { if (child.pid) process.kill(-child.pid, "SIGKILL"); } catch { /* It had ended already. */ }
    };
    const timer = setTimeout(() => stop("it took too long"), longest);
    child.stdout.on("data", (piece: Buffer) => { size += piece.length; if (size > mostOutput) stop("it wrote too much"); else output.push(piece); });
    child.stderr.on("data", (piece: Buffer) => { if (errors.length < 10_000) errors += piece.toString(); });
    child.stdin.on("error", () => { /* It ended without reading everything. Its exit code says how that went. */ });
    child.once("error", (error) => { clearTimeout(timer); reject(new Error(`openssl could not be started: ${error.message}`)); });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && !problem) resolve(Buffer.concat(output));
      else reject(new Error(`openssl ${args[0] ?? ""} failed: ${problem || said(errors) || `it ended with ${code}`}`));
    });
    child.stdin.end(input);
  });
}

/** The request for a certificate (PKCS #10, DER) for these names, signed with the key the certificate will be for. */
export async function certificateRequest(key: KeyObject, names: string[]): Promise<Buffer> {
  if (names.length === 0 || !names.every(isCertifiable)) throw new Error("A certificate cannot be asked for in these names.");
  const alternatives = names.map((name) => `DNS:${name}`).join(",");
  return runOpenssl(["req", "-new", "-sha256", "-key", "/dev/stdin", "-subj", "/", "-addext", `subjectAltName=${alternatives}`, "-outform", "DER"], key.export({ type: "pkcs8", format: "pem" }));
}
