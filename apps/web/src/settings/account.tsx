import type { Session } from "@newharness/protocol";
import { useCallback, useEffect, useState } from "react";
import { attempt, call, explain } from "../state/calls.ts";
import { refreshInfo } from "../state/info.ts";
import { routeAddress } from "../state/route.ts";
import { serverInfo } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { TextField } from "../ui/field.tsx";
import { formatWhen } from "../ui/format.ts";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import { Part } from "./part.tsx";
import { SecondFactorSetup } from "./second-factor.tsx";

const words = strings.account;

export function AccountSettings() {
  const user = useStore(serverInfo, (state) => state.info?.user);
  if (!user) return <Loading />;
  return (
    <>
      <PasswordPart />
      <SecondFactorPart on={user.secondFactor} />
      <SessionsPart />
      <Part title={strings.storage.yours} help={strings.storage.movedHelp}><a className="button" href={routeAddress({ screen: "settings", section: "storage" })}>{strings.settings.sections.storage}</a></Part>
    </>
  );
}

function PasswordPart() {
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const short = password.length < 10;
  const different = password !== again;
  const change = (): Promise<unknown> =>
    attempt(async () => {
      await call("account.changePassword", { password });
      setPassword("");
      setAgain("");
      showToast("info", words.passwordChanged);
    });
  return (
    <Part title={words.password} help={words.passwordHelp}>
      <form className="grid-two" onSubmit={(event) => event.preventDefault()}>
        <TextField label={words.newPassword} type="password" autoComplete="new-password" value={password} onChange={setPassword} maxLength={200} help={strings.passwords.help} />
        <TextField label={strings.passwords.again} type="password" autoComplete="new-password" value={again} onChange={setAgain} maxLength={200} problem={again && different ? strings.passwords.mismatch : null} />
      </form>
      <ActionButton look="primary" blocked={short ? strings.passwords.help : different ? strings.passwords.mismatch : null} action={change}>{words.changePassword}</ActionButton>
    </Part>
  );
}

function SecondFactorPart({ on }: { on: boolean }) {
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState(false);
  const added = async (): Promise<void> => {
    setAdding(false);
    await refreshInfo();
    showToast("info", words.secondEnabled);
  };
  const remove = (): Promise<unknown> =>
    attempt(async () => {
      await call("account.removeSecondFactor", {});
      await refreshInfo();
      showToast("info", words.secondRemoved);
    });
  return (
    <Part title={words.second} help={on ? words.secondOn : words.secondOff}>
      {on && <Button needsServer onClick={() => setRemoving(true)}>{words.removeSecond}</Button>}
      {!on && !adding && <Button needsServer onClick={() => setAdding(true)}>{words.start}</Button>}
      {!on && adding && <SecondFactorSetup onAdded={added} onCancel={() => setAdding(false)} />}
      {removing && <ConfirmDialog danger title={words.removeSecond} text={words.removeSecondText} action={strings.remove} onClose={() => setRemoving(false)} onConfirm={() => { setRemoving(false); void remove(); }} />}
    </Part>
  );
}

function SessionsPart() {
  const [state, setState] = useState<{ list: Session[] | null; problem: string | null }>({ list: null, problem: null });
  const load = useCallback(() => {
    call("account.sessions", {}).then((list) => setState({ list, problem: null }), (error: unknown) => setState({ list: null, problem: explain(error) }));
  }, []);
  useEffect(load, [load]);
  const revoke = (id: string): Promise<unknown> => attempt(async () => { await call("account.revokeSession", { id }); load(); });
  return (
    <Part title={words.sessions}>
      {state.problem && <Notice tone="error" action={<Button small onClick={load}>{strings.retry}</Button>}>{state.problem}</Notice>}
      {!state.list && !state.problem && <Loading />}
      <ul className="rows">
        {state.list?.map((session) => (
          <li key={session.id} className="row-card">
            <div className="row-main">
              <p className="download-name">{session.browser} {session.current && <Badge tone="accent">{words.current}</Badge>}</p>
              <p className="facts"><span>{words.from(session.address)}</span><span>{words.lastUsed(formatWhen(session.lastUsedAt))}</span><span>{words.expires(formatWhen(session.expiresAt))}</span></p>
            </div>
            {!session.current && <ActionButton small aria-label={words.revokeLabel(session.browser)} action={() => revoke(session.id)}>{words.revoke}</ActionButton>}
          </li>
        ))}
      </ul>
    </Part>
  );
}
