import type { AddressCheck } from "@newharness/protocol";
import { useCallback, useEffect, useState } from "react";
import { checkAddress } from "../protocol-client.ts";
import { GatePage } from "../signin/sign-in.tsx";
import { explain } from "../state/calls.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Loading, Notice } from "../ui/parts.tsx";
import "../styles/address.css";

const words = strings.address.phoneCheck;

/** A link works once, so one page tries it once, however often this is drawn. */
const tried = new Map<string, Promise<AddressCheck[]>>();
function tryOnce(token: string): Promise<AddressCheck[]> {
  const found = tried.get(token) ?? checkAddress(token);
  tried.set(token, found);
  // The link may not have been used up, so the person can try again.
  found.catch(() => tried.delete(token));
  return found;
}

/** What the link of a check opens on a phone. It tries the address by itself and needs no sign-in. */
export function CheckPage({ token }: { token: string }) {
  const [checks, setChecks] = useState<AddressCheck[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const run = useCallback((): void => {
    tryOnce(token).then(setChecks, (error: unknown) => setProblem(explain(error)));
  }, [token]);
  useEffect(run, [run]);
  // Whether the server itself finds the name is for the administrator, and stands on their page.
  const failed = checks?.filter(({ id, ok }) => id !== "lookup" && !ok);
  return (
    <GatePage title={words.title}>
      <div className="address-found" role="status">
        {!checks && !problem && <Loading label={words.checking} />}
        {problem && <Notice tone="error">{problem}</Notice>}
        {failed?.length === 0 && <><Notice icon="check"><strong>{words.works}</strong></Notice><p>{words.next}</p></>}
        {failed && failed.length > 0 && (
          <>
            <p><strong>{words.fails}</strong></p>
            {failed.map(({ id, problem: why }) => <Notice key={id} tone="error">{why}{id === "worker" && <p className="help">{words.worker}</p>}</Notice>)}
            <p>{words.after}</p>
          </>
        )}
      </div>
      {problem && <Button onClick={() => { setProblem(null); run(); }}>{strings.retry}</Button>}
    </GatePage>
  );
}
