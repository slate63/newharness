import type { Workspace } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { Part } from "../settings/part.tsx";
import { attempt, explain } from "../state/calls.ts";
import { gitHosts, loadGitHosts } from "../state/git-hosts.ts";
import { loadPulls, openPull, refreshPulls, usePullsOf } from "../state/pulls.ts";
import { routeAddress } from "../state/route.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { formatWhen } from "../ui/format.ts";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";
import { OpenPullDialog } from "./open-pull.tsx";
import { StateBadge } from "./state-badge.tsx";
import "../styles/pulls.css";

const words = strings.pulls.page;

/** The pull requests of the repository a workspace was cloned from. Without a saved account at its host, how to get there. */
export function PullList({ workspace }: { workspace: Workspace }) {
  const { id, origin, busy } = workspace;
  const hosts = useStore(gitHosts);
  const list = usePullsOf(id);
  const [asked, setAsked] = useState<{ done: boolean; problem: string | null }>({ done: false, problem: null });
  const [opening, setOpening] = useState(false);
  const host = URL.canParse(origin) ? new URL(origin) : null;
  const isSaved = host !== null && (hosts?.some(({ address }) => address === host.origin) ?? false);
  useEffect(() => { if (!gitHosts.get()) void attempt(loadGitHosts); }, []);
  useEffect(() => {
    if (!isSaved) return;
    let wanted = true;
    const tell = (problem: string | null): void => { if (wanted) setAsked({ done: true, problem }); };
    // What was kept is there at once; the host takes its time.
    void attempt(() => loadPulls(id), () => undefined);
    refreshPulls(id).then(() => tell(null), (error: unknown) => tell(explain(error)));
    return () => { wanted = false; };
  }, [id, isSaved]);
  const refresh = (): Promise<void> => refreshPulls(id).then(() => setAsked({ done: true, problem: null }), (error: unknown) => setAsked({ done: true, problem: explain(error) }));
  if (!host || !hosts) return null;
  return (
    <Part title={words.list}>
      {!isSaved ? <p>{words.needsHost(host.host)} <a href={routeAddress({ screen: "settings", section: "git-hosts" })}>{strings.pulls.hosts}</a></p> : (
        <>
          <div className="row-actions">
            <Button small needsServer blocked={busy ? strings.workspaces.gitBusy : null} onClick={() => setOpening(true)}>{words.open}</Button>
            <ActionButton small look="quiet" icon="retry" action={refresh}>{words.refresh}</ActionButton>
          </div>
          {asked.problem && <Notice tone="error">{asked.problem}</Notice>}
          {!list.length && (asked.done ? !asked.problem && <p className="empty">{words.none}</p> : <Loading label={words.asking} />)}
          <ul className="rows">
            {list.map((pull) => (
              <li key={pull.id} className="row-card">
                <div className="row-main">
                  <h3 className="row-title-link"><a href={routeAddress({ screen: "pull", id: pull.id })}><bdi>{words.name(pull.number, pull.title)}</bdi></a> <StateBadge pull={pull} /></h3>
                  <p className="facts"><span>{words.from(pull.head, pull.base)}</span><span>{words.by(pull.author)}</span><span>{formatWhen(pull.checkedAt)}</span></p>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {opening && <OpenPullDialog workspace={workspace} onClose={() => setOpening(false)} onOpened={openPull} />}
    </Part>
  );
}
