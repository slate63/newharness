import { useState } from "react";
import { SignInDialog } from "../connectors/sign-in-dialog.tsx";
import { connectors } from "../state/connectors.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Notice } from "../ui/parts.tsx";
import { signInNeeded } from "./describe-call.ts";

/** Below a call that failed because the person has to sign in again, for as long as that is so. */
export function SignInOffer({ detail }: { detail: unknown }) {
  const id = signInNeeded(detail);
  const connector = useStore(connectors, ({ list }) => (id === null ? undefined : list?.find((each) => each.id === id)));
  const [open, setOpen] = useState(false);
  if (!connector || (connector.state !== "needs-sign-in" && !open)) return null;
  return (
    <>
      <Notice tone="warn" action={<Button small look="primary" needsServer onClick={() => setOpen(true)}>{strings.connectors.signIn}</Button>}>{strings.services.page.ended(connector.name)}</Notice>
      {open && <SignInDialog connector={connector} onClose={() => setOpen(false)} />}
    </>
  );
}
