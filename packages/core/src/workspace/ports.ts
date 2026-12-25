import { stripVTControlCharacters } from "node:util";
import { proxyPort } from "@newharness/sandbox";

/** What servers for development use when nobody says otherwise. */
const usual = [3000, 3001, 4173, 4200, 4321, 5000, 5173, 8000, 8080, 8888];
/** Seconds after which a port is looked at, because a program says its address before or after it listens there. */
const looks = [1, 3, 10, 30];
const mostFound = 5;
const mostAsked = 20;
/** An address can come in two pieces. */
const keptTail = 200;

/** Whether a port in the sandbox can be reached from outside it at all. The command's own way out is none of them. */
export const isOpenable = (port: number): boolean => Number.isInteger(port) && port >= 1024 && port <= 65_535 && port !== proxyPort;

/** The ports in the addresses of this machine that a program printed. */
export function portsIn(output: string): number[] {
  const found = stripVTControlCharacters(output).matchAll(/(?<![\w.-])(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\]):(\d{4,5})(?!\d)/g);
  return [...new Set([...found].map(([, port]) => Number(port)))].filter(isOpenable);
}

export type PortWatch = { heard: (text: string) => void; end: () => void };
/** Finds the ports that a command opens: those it names, and those of `tried`. `answers` tries one, `found` is told of each once. */
export function watchPorts(answers: (port: number) => Promise<boolean>, found: (port: number) => void, tried: readonly number[] = usual): PortWatch {
  const timers = new Set<NodeJS.Timeout>();
  const known = new Set<number>();
  const asked = new Set<number>();
  let tail = "";
  let isOver = false;
  const isDone = () => isOver || known.size >= mostFound;
  const look = async (port: number): Promise<void> => {
    if (isDone() || known.has(port) || !(await answers(port)) || isDone() || known.has(port)) return;
    known.add(port);
    found(port);
  };
  const lookLater = (ports: readonly number[]) => {
    for (const seconds of looks) {
      const timer = setTimeout(async () => { timers.delete(timer); for (const port of ports) await look(port); }, seconds * 1000).unref();
      timers.add(timer);
    }
  };
  if (tried.length) lookLater(tried);
  return {
    heard: (text) => {
      if (isDone() || asked.size >= mostAsked) return;
      const all = tail + text;
      tail = all.slice(-keptTail);
      for (const port of portsIn(all)) {
        if (asked.has(port) || asked.size >= mostAsked) continue;
        asked.add(port);
        void look(port);
        lookLater([port]);
      }
    },
    end: () => { isOver = true; for (const timer of timers) clearTimeout(timer); timers.clear(); },
  };
}
