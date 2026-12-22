import type { AuditEntry, ConnectionLogEntry } from "@newharness/protocol";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { call, explain } from "../state/calls.ts";
import { useIsAdministrator } from "../state/server-info.ts";
import { strings } from "../strings.ts";
import { formatBytes, formatFull } from "../ui/format.ts";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import { Part } from "./part.tsx";

type Before = { before?: number };

/** A log read newest first, a page at a time. `load` must be stable. */
function useLog<T extends { id: number }>(load: (before: Before) => Promise<T[]>): { list: T[] | null; problem: string | null; more: (() => Promise<void>) | null; reload: () => Promise<void> } {
  const [state, setState] = useState<{ list: T[] | null; problem: string | null; ended: boolean }>({ list: null, problem: null, ended: false });
  const fetchPage = useCallback(
    (before: Before): Promise<void> =>
      load(before).then(
        (page) => setState(({ list }) => ({ list: before.before === undefined ? page : [...(list ?? []), ...page], problem: null, ended: page.length === 0 })),
        (error: unknown) => setState((state) => ({ ...state, problem: explain(error) })),
      ),
    [load],
  );
  useEffect(() => void fetchPage({}), [fetchPage]);
  const last = state.list?.at(-1);
  return { list: state.list, problem: state.problem, reload: () => fetchPage({}), more: last && !state.ended ? () => fetchPage({ before: last.id }) : null };
}

function LogTable({ heads, empty, log, children }: { heads: string[]; empty: string; log: { list: unknown[] | null; problem: string | null; more: (() => Promise<void>) | null; reload: () => Promise<void> }; children: ReactNode }) {
  return (
    <>
      {log.problem && <Notice tone="error" action={<ActionButton small action={log.reload}>{strings.retry}</ActionButton>}>{log.problem}</Notice>}
      {!log.list && !log.problem && <Loading />}
      {log.list?.length === 0 && <p className="empty">{empty}</p>}
      {log.list && log.list.length > 0 && (
        <div className="table-box" tabIndex={0} role="region" aria-label={strings.code.table}>
          <table className="log"><thead><tr>{heads.map((head) => <th key={head} scope="col">{head}</th>)}</tr></thead><tbody>{children}</tbody></table>
        </div>
      )}
      {log.more && <ActionButton action={log.more}>{strings.loadMore}</ActionButton>}
    </>
  );
}

const loadConnections = (before: Before): Promise<ConnectionLogEntry[]> => call("privacy.log", before);
const loadAudit = (before: Before): Promise<AuditEntry[]> => call("server.audit", before);

export function ConnectionLog() {
  const words = strings.privacy;
  const administrator = useIsAdministrator();
  const log = useLog(loadConnections);
  return (
    <Part title={words.log} help={<>{words.logHelp} {words.noTelemetry}</>}>
      <LogTable heads={[words.when, ...(administrator ? [words.who] : []), words.purpose, words.where, words.result, words.sent, words.received]} empty={words.empty} log={log}>
        {log.list?.map((entry) => (
          <tr key={entry.id}>
            <td>{formatFull(entry.at)}</td>
            {administrator && <td>{entry.user}</td>}
            <td>{words.purposes[entry.purpose] ?? entry.purpose}</td>
            <td className="mono">{entry.host}:{entry.port}</td>
            <td>{entry.allowed ? words.allowed : <><Badge tone="warn">{words.refused}</Badge> {entry.reason}</>}</td>
            <td className="number">{formatBytes(entry.bytesUp)}</td>
            <td className="number">{formatBytes(entry.bytesDown)}</td>
          </tr>
        ))}
      </LogTable>
    </Part>
  );
}

export function AuditLog() {
  const words = strings.audit;
  const log = useLog(loadAudit);
  return (
    <Part title={words.title} help={words.help}>
      <LogTable heads={[words.when, words.who, words.action, words.detail]} empty={words.empty} log={log}>
        {log.list?.map((entry) => <tr key={entry.id}><td>{formatFull(entry.at)}</td><td>{entry.user}</td><td>{entry.action}</td><td>{entry.detail}</td></tr>)}
      </LogTable>
    </Part>
  );
}
