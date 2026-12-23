import { signInRequests, type SignInState } from "@newharness/protocol";
import { useEffect, useRef, useState, type ReactNode, type SubmitEvent } from "react";
import type { SignInKind } from "../protocol-client.ts";
import { explain } from "../state/calls.ts";
import { chooseThemeOnDevice } from "../state/preferences.ts";
import { session, submitSignIn } from "../state/session.ts";
import { sharedNotice } from "../state/shared.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { TextField } from "../ui/field.tsx";
import { formatWait } from "../ui/format.ts";
import { Mark } from "../ui/icons.tsx";
import { CopyButton, Notice } from "../ui/parts.tsx";
import { ThemeChoice } from "../ui/theme-choice.tsx";

const words = { setup: strings.setup, signin: strings.signIn, invitation: strings.invitation, reset: strings.reset };

/** The page before there is a session. The frame names the product and is honest about who can read what. */
export function SignInPage({ setup }: { setup: boolean }) {
  const [kind, setKind] = useState<SignInKind>(setup ? "setup" : "signin");
  const notice = useStore(session, (state) => state.notice);
  const shared = useStore(sharedNotice);
  const shown = setup ? "setup" : kind === "setup" ? "signin" : kind;
  return (
    <GatePage title={words[shown].title} honest>
      {notice && <Notice>{notice}</Notice>}
      {shared && <Notice>{shared}</Notice>}
      <CredentialsForm key={shown} kind={shown} onReset={() => setKind("signin")} />
      {shown === "signin" && (
        <div className="gate-links">
          <Button look="quiet" small onClick={() => setKind("invitation")}>{strings.signIn.haveInvitation}</Button>
          <Button look="quiet" small onClick={() => setKind("reset")}>{strings.signIn.haveReset}</Button>
        </div>
      )}
      {(shown === "invitation" || shown === "reset") && <div className="gate-links"><Button look="quiet" small icon="chevronLeft" onClick={() => setKind("signin")}>{strings.signIn.backToSignIn}</Button></div>}
    </GatePage>
  );
}

export function GatePage({ title, children, honest = false }: { title: string; children: ReactNode; honest?: boolean }) {
  return (
    <main className="gate">
      <ThemeChoice small onChoose={chooseThemeOnDevice} />
      <div className="gate-box">
        <p className="gate-name"><Mark size={28} />{strings.app}</p>
        <h1>{title}</h1>
        {children}
      </div>
      {honest && <p className="gate-honest">{strings.signIn.honest}</p>}
    </main>
  );
}

function CredentialsForm({ kind, onReset }: { kind: SignInKind; onReset: () => void }) {
  const [values, setValues] = useState({ code: "", username: "", password: "", again: "", secondFactor: "" });
  const [answer, setAnswer] = useState<SignInState | null>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const wait = useCountdown(answer);
  const form = useRef<HTMLFormElement>(null);
  const choosing = kind !== "signin";
  const needsCode = kind === "signin" && answer?.needsSecondFactor === true;
  const set = (name: keyof typeof values) => (value: string) => setValues((previous) => ({ ...previous, [name]: value }));

  const submit = async (event: SubmitEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy || wait > 0) return;
    const body: Record<string, string> = { username: values.username.trim(), password: values.password };
    if (choosing) body["code"] = values.code.trim();
    if (needsCode) body["secondFactor"] = values.secondFactor.replace(/\s/g, "");
    const found = check(kind, body, choosing ? values.again : null, needsCode);
    setProblems(found);
    if (Object.keys(found).length > 0) {
      const first = form.current?.elements.namedItem(Object.keys(found)[0] ?? "");
      if (first instanceof HTMLElement) first.focus();
      return;
    }
    setBusy(true);
    setFailure(null);
    try {
      const result = await submitSignIn(kind, body);
      setAnswer(result);
      if (kind === "reset" && !result.problem) onReset();
    } catch (error) {
      setFailure(explain(error));
    } finally {
      setBusy(false);
    }
  };

  const problem = failure ?? (wait > 0 ? strings.signIn.wait(formatWait(wait)) : answer?.problem) ?? null;
  return (
    <form ref={form} onSubmit={(event) => void submit(event)} noValidate>
      {kind !== "signin" && <p>{words[kind].intro}</p>}
      {choosing && (
        <TextField label={kind === "setup" ? strings.setup.code : kind === "invitation" ? strings.invitation.code : strings.reset.code} name="code" value={values.code} onChange={set("code")}
          autoComplete="off" spellCheck={false} autoCapitalize="none" autoFocus problem={problems["code"]}
          help={kind === "setup" && <>{strings.setup.codeHelp}<span className="command"><code>{strings.setup.command}</code><CopyButton iconOnly small text={strings.setup.command} /></span></>} />
      )}
      <TextField label={strings.signIn.username} name="username" value={values.username} onChange={set("username")} autoComplete="username" spellCheck={false} autoCapitalize="none"
        autoFocus={!choosing} problem={problems["username"]} help={kind === "setup" || kind === "invitation" ? strings.passwords.usernameHelp : undefined} />
      <TextField label={choosing ? strings.passwords.choose : strings.signIn.password} name="password" type="password" value={values.password} onChange={set("password")}
        autoComplete={choosing ? "new-password" : "current-password"} problem={problems["password"]} help={choosing ? strings.passwords.help : undefined} />
      {choosing && <TextField label={strings.passwords.again} name="again" type="password" value={values.again} onChange={set("again")} autoComplete="new-password" problem={problems["again"]} />}
      {needsCode && (
        <TextField label={strings.signIn.code} name="secondFactor" value={values.secondFactor} onChange={set("secondFactor")} inputMode="numeric" autoComplete="one-time-code" autoFocus
          help={strings.signIn.codeNeeded} problem={problems["secondFactor"]} />
      )}
      <div role="alert">{problem && <Notice tone="error">{problem}</Notice>}</div>
      <Button type="submit" look="primary" className="gate-submit" blocked={busy ? strings.loading : wait > 0 ? strings.signIn.wait(formatWait(wait)) : null}>{words[kind].submit}</Button>
      {kind === "signin" && <p className="help">{strings.signIn.forgot}</p>}
    </form>
  );
}

function check(kind: SignInKind, body: Record<string, string>, again: string | null, needsCode: boolean): Record<string, string> {
  const problems: Record<string, string> = {};
  for (const name of ["code", "username", "password"]) if (body[name] === "") problems[name] = strings.passwords.required;
  if (needsCode && !body["secondFactor"]) problems["secondFactor"] = strings.passwords.required;
  const parsed = signInRequests[kind].safeParse(body);
  for (const issue of parsed.error?.issues ?? []) problems[String(issue.path[0])] ??= issue.message;
  if (again !== null && again !== body["password"]) problems["again"] = strings.passwords.mismatch;
  return problems;
}

/** Seconds left before the server accepts another attempt. */
function useCountdown(answer: SignInState | null): number {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    const seconds = answer?.retryAfterSeconds ?? 0;
    const until = Date.now() + seconds * 1000;
    const tick = (): void => setLeft(Math.max(0, Math.ceil((until - Date.now()) / 1000)));
    tick();
    if (seconds <= 0) return;
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [answer]);
  return left;
}
