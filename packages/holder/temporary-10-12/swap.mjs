// Puts a link in the place of a folder and back, as fast as it can, until it is told to stop.
import { existsSync, lstatSync, renameSync, rmSync, symlinkSync } from "node:fs";
const [, , place, outside, burst, what] = process.argv;
const away = `${place}-away`, kind = what === "file" ? "file" : process.platform === "win32" ? "junction" : "dir";
let count = 0, failed = 0, stop = false, resting = false, replaced = 0;
const again = (work) => { for (let i = 0; ; i++) try { return work(); } catch (error) { if (i > 5000) throw error; } };
process.on("message", (m) => { if (m === "stop") stop = true; if (m === "rest") { resting = true; process.send({ rested: true, replaced, count, failed }); } if (m === "go" && resting) { resting = false; turn(); } });
const once = () => {
  // While the server's side has something open below it, Windows does not let the folder go.
  try { renameSync(place, away); } catch { failed++; return; }
  again(() => { try { symlinkSync(outside, place, kind); } catch (error) { if (error.code === "EEXIST" && !lstatSync(place).isSymbolicLink()) { rmSync(place, { recursive: true, force: true }); replaced++; } throw error; } });
  again(() => rmSync(place));
  again(() => { if (existsSync(place) && !lstatSync(place).isSymbolicLink()) { rmSync(place, { recursive: true, force: true }); replaced++; } renameSync(away, place); });
  count++;
};
const turn = () => {
  if (resting) return;
  for (let i = 0; i < (Number(burst) || 50) && !stop; i++) once();
  if (stop) { process.send({ done: count, failed }, () => process.exit(0)); return; }
  process.send({ count, failed });
  if (Number(burst)) setTimeout(turn, Number(process.env.SWAP_PAUSE) || 130); else setImmediate(turn);
};
turn();
