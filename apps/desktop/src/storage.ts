import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Origins, readAddress } from "./session-rules.ts";

/** What the app keeps between two starts, in a folder that only the person can open. */
export class AppStorage {
  readonly #folder: string;
  constructor(folder: string) {
    this.#folder = folder;
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    chmodSync(folder, 0o700);
  }

  /** The one server this app knows. Undefined before the first start, and when the file is damaged. */
  server(): Origins | undefined {
    try {
      const { address, panel } = JSON.parse(readFileSync(join(this.#folder, "server.json"), "utf8")) as Record<string, unknown>;
      const origins = { server: readAddress(String(address)), panel: readAddress(String(panel)) };
      return origins.server && origins.panel ? { server: origins.server, panel: origins.panel } : undefined;
    } catch { return undefined; }
  }
  saveServer({ server, panel }: Origins): void { this.#write("server.json", { address: server, panel }); }

  /** Whether the computer is kept awake while the app works. */
  keepsAwake(): boolean {
    try { return (JSON.parse(readFileSync(join(this.#folder, "daily.json"), "utf8")) as { keepsAwake?: unknown }).keepsAwake === true; } catch { return false; }
  }
  saveKeepsAwake(keepsAwake: boolean): void { this.#write("daily.json", { keepsAwake }); }

  /** The old file stays whole until the new one is. */
  #write(name: string, value: unknown): void {
    const file = join(this.#folder, name);
    writeFileSync(`${file}.new`, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    renameSync(`${file}.new`, file);
  }
}
