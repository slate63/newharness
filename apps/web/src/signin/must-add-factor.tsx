import { SecondFactorSetup } from "../settings/second-factor.tsx";
import { PasswordDialog } from "../shell/confirm-dialog.tsx";
import { attempt } from "../state/calls.ts";
import { signOut } from "../state/session.ts";
import { catchUp } from "../state/start.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { GatePage } from "./sign-in.tsx";

const words = strings.mustAdd;

/** The administrator requires a second factor and this person has none yet. Nothing else works until it is added. */
export function MustAddFactor() {
  return (
    <GatePage title={words.title}>
      <p>{words.text}</p>
      <SecondFactorSetup onAdded={async () => void (await attempt(catchUp))} />
      <div className="gate-links"><Button look="quiet" small icon="out" needsServer onClick={() => void attempt(signOut)}>{strings.menu.signOut}</Button></div>
      <PasswordDialog />
    </GatePage>
  );
}
