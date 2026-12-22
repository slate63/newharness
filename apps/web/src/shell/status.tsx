import { useEffect, useRef } from "react";
import { announcements, announce } from "../state/announcer.ts";
import { serverInfo } from "../state/server-info.ts";
import { client, link } from "../state/session.ts";
import { useStore } from "../state/store.ts";
import { dismissToast, toasts } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { Button, IconButton } from "../ui/button.tsx";
import { Icon } from "../ui/icons.tsx";

/** Shown while the server cannot be reached. Everything that needs it is switched off with the same reason. */
export function ConnectionBanner() {
  const { status, ready } = useStore(link);
  const lost = ready && status !== "open";
  const wasLost = useRef(false);
  useEffect(() => {
    if (wasLost.current && !lost) announce(strings.connection.back);
    wasLost.current = lost;
  }, [lost]);
  return (
    <div role="alert">
      {lost && (
        <div className="banner">
          <Icon name="offline" />
          <span>{strings.connection.lost}</span>
          <Button small onClick={() => client.hurry()}>{strings.connection.retryNow}</Button>
        </div>
      )}
    </div>
  );
}

/** Messages take their own place at the top, pushing the page down, so they never cover a control. Before sign-in they float. */
export function Toasts({ floating = false }: { floating?: boolean }) {
  const { list } = useStore(toasts);
  return (
    <div className={floating ? "toasts toasts-floating" : "toasts"} role="status">
      {list.map((toast) => (
        <div key={toast.id} className={`toast toast-${toast.tone}`}>
          {toast.tone === "error" && <Icon name="warning" />}
          <span>{toast.text}</span>
          {toast.action && <Button small onClick={() => { toast.action?.run(); dismissToast(toast.id); }}>{toast.action.label}</Button>}
          <IconButton small icon="close" label={strings.dismiss} onClick={() => dismissToast(toast.id)} />
        </div>
      ))}
    </div>
  );
}

export function Announcer() {
  const { list } = useStore(announcements);
  return <div className="visually-hidden" aria-live="polite" aria-relevant="additions">{list.map((item) => <p key={item.id}>{item.text}</p>)}</div>;
}

/** The offline switch and the helper's activity: the two things about the network a person should always see. */
export function NetworkStatus() {
  const { info, networkActive } = useStore(serverInfo);
  return (
    <>
      {info?.offline && <span className="status status-warn" title={strings.connection.offlineDetail}><Icon name="offline" size={16} />{strings.connection.offline}</span>}
      {networkActive && <span className="status" title={strings.connection.networkDetail}><Icon name="network" size={16} />{strings.connection.network}</span>}
    </>
  );
}
