import { CallLog } from "../src/index.ts";
const log = new CallLog(process.argv[2] as string);
process.send?.("go"); for (let i = 0; ; i++) { log.end(log.begin("f1", "writeText", `file-${i}`), "done"); if (i % 50 === 0) await new Promise((next) => { setImmediate(next); }); }
