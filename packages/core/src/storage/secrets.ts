import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export interface SecretStore {
  get(owner: string, name: string): string | undefined;
  set(owner: string, name: string, value: string): void;
  delete(owner: string, name: string): void;
  deleteAll(owner: string): void;
}

/** The owner of secrets that belong to the server and not to one person. */
export const SERVER_OWNER = "server";

/** Only a missing file gets a new key, and "wx" refuses to replace one that appeared since the read. */
function readOrCreateKey(path: string): Buffer {
  try { return readFileSync(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  const key = randomBytes(32);
  writeFileSync(path, key, { mode: 0o400, flag: "wx" });
  return key;
}

/** Files in the data volume, encrypted with a key derived for each owner from the server's own. */
export class FileSecretStore implements SecretStore {
  readonly #master: Buffer;
  readonly #folder: string;

  constructor(dataDir: string) {
    const keyPath = join(dataDir, "keys", "master.key");
    this.#folder = join(dataDir, "secrets");
    mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
    mkdirSync(this.#folder, { recursive: true, mode: 0o700 });
    this.#master = readOrCreateKey(keyPath);
  }

  /** Also used to sign short-lived values. */
  key(owner: string, use: string): Buffer { return Buffer.from(hkdfSync("sha256", this.#master, owner, `newharness/${use}`, 32)); }

  #path(owner: string): string { return join(this.#folder, `${owner}.enc`); }

  #read(owner: string): Record<string, string> {
    const path = this.#path(owner);
    if (!existsSync(path)) return {};
    const bytes = readFileSync(path);
    const cipher = createDecipheriv("aes-256-gcm", this.key(owner, "secrets"), bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(12, 28));
    cipher.setAAD(Buffer.from(owner));
    return JSON.parse(Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("utf8")) as Record<string, string>;
  }

  #write(owner: string, values: Record<string, string>): void {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key(owner, "secrets"), nonce);
    cipher.setAAD(Buffer.from(owner));
    const body = Buffer.concat([cipher.update(JSON.stringify(values), "utf8"), cipher.final()]);
    const path = this.#path(owner);
    writeFileSync(`${path}.new`, Buffer.concat([nonce, cipher.getAuthTag(), body]), { mode: 0o600 });
    chmodSync(`${path}.new`, 0o600);
    renameSync(`${path}.new`, path);
  }

  get(owner: string, name: string): string | undefined { return this.#read(owner)[name]; }
  set(owner: string, name: string, value: string): void { this.#write(owner, { ...this.#read(owner), [name]: value }); }
  delete(owner: string, name: string): void {
    const { [name]: _removed, ...rest } = this.#read(owner);
    this.#write(owner, rest);
  }
  deleteAll(owner: string): void { rmSync(this.#path(owner), { force: true }); }
}
