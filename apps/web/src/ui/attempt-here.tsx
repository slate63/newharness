import { useState, type ReactNode } from "react";
import { attempt } from "../state/calls.ts";
import { Notice } from "./parts.tsx";

/** Like `attempt`, but a failure is shown in place. An open dialog covers the messages at the top of the page. */
export function useAttemptHere(): [ReactNode, typeof attempt] {
  const [problem, setProblem] = useState<string | null>(null);
  const attemptHere: typeof attempt = (action) => {
    setProblem(null);
    return attempt(action, setProblem);
  };
  return [problem && <div key="problem" role="alert"><Notice tone="error">{problem}</Notice></div>, attemptHere];
}
