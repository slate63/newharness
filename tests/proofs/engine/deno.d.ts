/** The few parts of Deno that `inside.ts` uses. */
declare const Deno: {
  args: string[];
  version: { deno: string };
  stdin: { readSync(into: Uint8Array): number | null };
  stdout: { writeSync(from: Uint8Array): number };
  permissions: { revokeSync(which: { name: string }): unknown };
  exit(code: number): never;
} | undefined;
