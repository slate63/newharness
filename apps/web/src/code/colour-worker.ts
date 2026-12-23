import { type Mark, marksOf } from "./marks.ts";

/** Finds the colours beside the page, so that a long text holds up nothing. It gets text and answers with places in it. */
const answer = (message: { job: number; marks: Mark[] }): void => self.postMessage(message);

self.onmessage = ({ data, origin }: MessageEvent<{ job: number; text: string; language: string }>) => {
  // Only the page that made the worker can reach it, and browsers name no origin then.
  if (origin !== "" && origin !== self.location.origin) return;
  answer({ job: data.job, marks: marksOf(data.text, data.language) });
};
// Job 0 is nobody's. It says that the worker is loaded, and the time of a job counts from then on.
answer({ job: 0, marks: [] });
