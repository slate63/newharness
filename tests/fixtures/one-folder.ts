import { chmodSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

const isRunning = (pid: number) => { try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; } };

function remove(folder: string): void {
  try { rmSync(folder, { recursive: true, force: true }); } catch {
    // Some tests take the right to write away from a folder.
    for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) if (entry.isDirectory()) try { chmodSync(join(entry.parentPath, entry.name), 0o700); } catch { /* removing it says more */ }
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * One folder for everything that the tests of a run put on the disk. It is gone when they end. The name is short, because the path of a
 * socket may have no more than about a hundred characters, and says whose it is, so that the next run removes what a broken-off one left.
 */
export function setup(): () => void {
  for (const name of readdirSync("/tmp")) {
    const pid = Number(/^nh-run-(\d+)-/.exec(name)?.[1]);
    if (pid && !isRunning(pid)) try { remove(join("/tmp", name)); } catch { /* another person's */ }
  }
  const before = process.env.TMPDIR;
  // Each group of tests in a run asks for it. The first makes it for all of them.
  if (before?.includes(`/nh-run-${process.pid}-`)) return () => undefined;
  const folder = realpathSync(mkdtempSync(`/tmp/nh-run-${process.pid}-`));
  process.env.TMPDIR = folder;
  return () => {
    if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before;
    remove(folder);
  };
}
