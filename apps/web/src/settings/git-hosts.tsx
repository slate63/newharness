import type { GitHost } from "@newharness/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { attempt, call, explain } from "../state/calls.ts";
import { gitHosts, loadGitHosts } from "../state/git-hosts.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog, Dialog } from "../ui/dialog.tsx";
import { TextField } from "../ui/field.tsx";
import { formatFull } from "../ui/format.ts";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import { Part } from "./part.tsx";
import "../styles/pulls.css";

const words = strings.pulls;
const isPast = (iso: string): boolean => Date.parse(iso) <= Date.now();

/** The person's accounts at git hosts. A token goes in here and never comes back. */
export function GitHostSettings() {
  const hosts = useStore(gitHosts);
  const [problem, setProblem] = useState<string | null>(null);
  const [editing, setEditing] = useState<GitHost | "new" | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const load = useCallback(() => { loadGitHosts().then(() => setProblem(null), (error: unknown) => setProblem(explain(error))); }, []);
  useEffect(load, [load]);
  return (
    <>
      <Part title={words.hosts} help={words.lead} action={<Button ref={addButton} small icon="plus" needsServer onClick={() => setEditing("new")}>{words.add}</Button>}>
        {problem && <Notice tone="error" action={<Button small onClick={load}>{strings.retry}</Button>}>{problem}</Notice>}
        {!hosts && !problem && <Loading />}
        {hosts?.length === 0 && <p className="empty">{words.none}</p>}
        <ul className="rows">{hosts?.map((host) => <HostRow key={host.id} host={host} onEdit={() => setEditing(host)} onRemoved={() => addButton.current?.focus()} />)}</ul>
      </Part>
      {editing && <HostDialog host={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function HostRow({ host: { id, kind, address, userName, rights, missing, expiresAt, problem }, onEdit, onRemoved }: { host: GitHost; onEdit: () => void; onRemoved: () => void }) {
  const [asking, setAsking] = useState(false);
  const test = (): Promise<unknown> => attempt(async () => {
    const tested = await call("gitHosts.test", { id });
    await loadGitHosts();
    if (!tested.problem) showToast("info", words.worked);
  });
  const remove = (): void => {
    setAsking(false);
    void attempt(async () => {
      await call("gitHosts.remove", { id });
      await loadGitHosts();
      showToast("info", words.removed(address));
      // The button that had the focus goes away with the host.
      onRemoved();
    });
  };
  return (
    <li className="row-card">
      <div className="row-main">
        <h3 className="download-name">{address} <Badge>{words.kinds[kind]}</Badge></h3>
        <p className="facts">
          <span>{words.as(userName)}</span>
          {expiresAt && <span>{(isPast(expiresAt) ? words.ended : words.ends)(formatFull(expiresAt))}</span>}
          <span>{rights.length ? words.may(rights.join(", ")) : missing.length ? null : words.notKnown}</span>
        </p>
        <div role="status">
          {problem && <p className="problem">{problem}</p>}
          {!problem && missing.length > 0 && <p className="problem">{words.missing(missing.join(", "))}</p>}
        </div>
      </div>
      <div className="git-host-actions">
        <ActionButton small aria-label={words.testLabel(address)} busyLabel={words.testing} action={test}>{words.test}</ActionButton>
        <Button small needsServer aria-label={words.editLabel(address)} onClick={onEdit}>{words.edit}</Button>
        <Button small needsServer aria-label={words.removeLabel(address)} onClick={() => setAsking(true)}>{strings.remove}</Button>
      </div>
      {asking && <ConfirmDialog danger title={words.removeTitle(address)} text={words.removeText} action={strings.remove} onClose={() => setAsking(false)} onConfirm={remove} />}
    </li>
  );
}

/** As the server compares them: a token belongs to one scheme, host and port. */
function originOf(address: string): string {
  const text = address.trim(), url = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  return url ? url.origin : text;
}

function HostDialog({ host, onClose }: { host: GitHost | null; onClose: () => void }) {
  const [address, setAddress] = useState(host?.address ?? "");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const moved = host !== null && originOf(address) !== host.address;
  const missing = !address.trim() || (!token.trim() && (host === null || moved)) ? strings.passwords.required : null;
  const save = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    await attempt(async () => {
      const saved = await call("gitHosts.save", { ...(host && { id: host.id }), address: address.trim(), ...(token.trim() && { token: token.trim() }) });
      await loadGitHosts();
      if (!saved.problem) showToast("info", words.worked);
      onClose();
    }, setProblem);
    setBusy(false);
  };
  return (
    <Dialog title={host ? words.editTitle : words.add} onClose={onClose}>
      <form onSubmit={(event) => { event.preventDefault(); if (!missing && !busy) void save(); }}>
        <TextField label={words.address} value={address} onChange={setAddress} help={words.addressHelp} placeholder="https://github.com" inputMode="url" autoCapitalize="none" spellCheck={false} autoComplete="off" maxLength={300} autoFocus />
        {/^http:/i.test(address.trim()) && <Notice tone="warn">{words.plain}</Notice>}
        <TextField label={words.token} type="password" value={token} onChange={setToken} help={host ? (moved ? words.tokenMoved : words.tokenKept) : words.tokenHelp} autoComplete="off" maxLength={1000} />
        <details className="custom-settings">
          <summary>{words.needed}</summary>
          <dl className="facts-list git-host-rights">{words.rights.map(([kind, rights]) => <div key={kind}><dt>{kind}</dt><dd>{rights}</dd></div>)}</dl>
        </details>
        <div role="alert">{problem && <Notice tone="error">{problem}</Notice>}</div>
        <div className="dialog-actions">
          <Button onClick={onClose}>{strings.cancel}</Button>
          <Button type="submit" look="primary" needsServer blocked={busy ? words.saving : missing}>{busy ? words.saving : words.save}</Button>
        </div>
      </form>
    </Dialog>
  );
}
