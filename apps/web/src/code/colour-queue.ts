import type { Mark } from "./marks.ts";

/** What is used of a worker. */
export type ColourWorker = Pick<Worker, "onmessage" | "onerror" | "postMessage" | "terminate">;
type Answer = { job: number; marks: Mark[] };
/** Gets the colours of a text, or null when it has to stay plain. */
type Heard = (marks: Mark[] | null) => void;
type Job = { job: number; text: string; language: string; heard: Heard | null };

/** A hostile text can keep a pattern busy for ever. */
const longestJob = 1000;

/** One worker for the page, made with the first text. It gets one text at a time, so that one it cannot finish costs only itself. The function that comes back drops the text. */
export function colourQueue(makeWorker: () => ColourWorker): (text: string, language: string, heard: Heard) => () => void {
  let worker: ColourWorker | null = null;
  let isLoaded = false;
  let running: Job | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting: Job[] = [];
  let count = 0;

  function finish(marks: Mark[] | null): void {
    clearTimeout(timer);
    const heard = running?.heard;
    running = null;
    heard?.(marks);
    next();
  }
  function giveUp(): void {
    worker?.terminate();
    worker = null;
    isLoaded = false;
    finish(null);
  }
  function send(): void {
    if (!worker || !running) return;
    timer = setTimeout(giveUp, longestJob);
    worker.postMessage({ job: running.job, text: running.text, language: running.language });
  }
  function start(): void {
    try {
      const made = makeWorker();
      made.onmessage = ({ data }: MessageEvent<Answer>) => {
        if (made !== worker) return;
        if (data.job === 0) {
          isLoaded = true;
          send();
        } else if (data.job === running?.job) finish(data.marks);
      };
      made.onerror = () => {
        if (made === worker) giveUp();
      };
      worker = made;
    } catch {
      giveUp();
    }
  }
  function next(): void {
    if (running) return;
    running = waiting.shift() ?? null;
    if (!running) return;
    if (!worker) start();
    else if (isLoaded) send();
  }

  return (text, language, heard) => {
    const job: Job = { job: ++count, text, language, heard };
    waiting.push(job);
    next();
    return () => {
      job.heard = null;
      waiting = waiting.filter((other) => other !== job);
    };
  };
}

/** Finds the colours of a text beside the page. */
export const findColours = colourQueue(() => new Worker(new URL("./colour-worker.ts", import.meta.url), { type: "module" }));
