import type { NoticeHost } from "@newharness/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { Part } from "../settings/part.tsx";
import { attempt, explain } from "../state/calls.ts";
import { changeNoticeServer, loadNoticeServer, noticeDevices, noticeServer } from "../state/notice-devices.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { ConfirmDialog } from "../ui/dialog.tsx";
import { Switch, TextField } from "../ui/field.tsx";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";

const words = strings.notices.allowed;
/** As many as the server takes. */
const mostHosts = 20;

/** For administrators: where notifications may go. Every change asks for the password. */
export function AllowedHosts() {
  const server = useStore(noticeServer);
  const noPush = useStore(noticeDevices, (found) => found?.blocked || strings.loading);
  const [problem, setProblem] = useState<string | null>(null);
  const [host, setHost] = useState("");
  const [home, setHome] = useState(false);
  const field = useRef<HTMLDivElement>(null);
  const load = useCallback((): void => void loadNoticeServer().then(() => setProblem(null), (error: unknown) => setProblem(explain(error))), []);
  useEffect(load, [load]);
  if (!server) return <Part title={words.title}>{problem ? <Notice tone="error" action={<Button small onClick={load}>{strings.retry}</Button>}>{problem}</Notice> : <Loading />}</Part>;

  const full = server.hosts.length >= mostHosts ? words.full(mostHosts) : null;
  const change = (next: Parameters<typeof changeNoticeServer>[0]): Promise<true | undefined> => { setProblem(null); return attempt(() => changeNoticeServer(next), setProblem); };
  const replace = (entry: NoticeHost): Promise<unknown> => change((now) => ({ ...now, hosts: now.hosts.map((each) => (each.host === entry.host ? entry : each)) }));
  const add = async (): Promise<void> => {
    if (!await change((now) => ({ ...now, hosts: [...now.hosts, { host: host.trim(), home }] }))) return;
    setHost("");
    setHome(false);
  };
  const remove = async (gone: string): Promise<void> => {
    // The button that had the focus goes away with the host.
    if (await change((now) => ({ ...now, hosts: now.hosts.filter((each) => each.host !== gone) }))) field.current?.querySelector("input")?.focus();
  };
  return (
    <Part title={words.title} help={words.lead}>
      <Switch label={words.push} help={<>{words.pushHelp}{!server.push && ` ${noPush}`}</>} blocked={server.push ? null : noPush} checked={server.push} onChange={(push) => change((now) => ({ ...now, push }))} />
      {server.hosts.length === 0 && <p className="empty">{words.none}</p>}
      <ul className="rows">{server.hosts.map((each) => <HostRow key={each.host} entry={each} onChange={replace} onRemove={remove} />)}</ul>
      <div ref={field} className="notice-host">
        <TextField label={words.host} help={words.hostHelp} maxLength={300} spellCheck={false} autoCapitalize="none" autoComplete="off" value={host} onChange={(next) => { setHost(next); setProblem(null); }} />
        <label className="radio"><input type="checkbox" checked={home} onChange={(event) => { setHome(event.target.checked); setProblem(null); }} /><span>{strings.notices.add.home}</span></label>
        <div role="status">{problem ? <Notice tone="error">{problem}</Notice> : full && <p className="help">{full}</p>}</div>
        <div><ActionButton look="primary" blocked={full ?? (host.trim() ? null : words.needsHost)} action={add}>{words.allow}</ActionButton></div>
      </div>
    </Part>
  );
}

function HostRow({ entry: { host, home }, onChange, onRemove }: { entry: NoticeHost; onChange: (entry: NoticeHost) => Promise<unknown>; onRemove: (host: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const run = (action: Promise<unknown>): void => { setBusy(true); void action.finally(() => setBusy(false)); };
  return (
    <li className="row-card">
      <div className="row-main">
        <p className="download-name">{host}</p>
        <label className="radio"><input type="checkbox" checked={home} aria-label={words.homeOf(host)} disabled={busy} onChange={() => run(onChange({ host, home: !home }))} /><span>{strings.notices.add.home}</span></label>
      </div>
      <Button small needsServer blocked={busy ? strings.saving : null} aria-label={words.removeLabel(host)} onClick={() => setAsking(true)}>{strings.remove}</Button>
      {asking && <ConfirmDialog danger title={words.removeTitle(host)} text={words.removeText} action={strings.remove} onClose={() => setAsking(false)} onConfirm={() => { setAsking(false); run(onRemove(host)); }} />}
    </li>
  );
}
