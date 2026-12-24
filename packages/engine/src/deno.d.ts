/** The few parts of Deno that this program uses. */
declare const Deno: {
  args: string[];
  version: { deno: string };
  stdin: { readSync(into: Uint8Array): number | null };
  stdout: { writeSync(from: Uint8Array): number };
  permissions: { revokeSync(which: { name: string }): unknown };
  exit(code: number): never;
  openSync(path: string): unknown;
  connect(to: { hostname: string; port: number }): Promise<unknown>;
  Command: new (program: string) => { outputSync(): unknown };
};
