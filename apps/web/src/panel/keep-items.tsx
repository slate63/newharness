import { useEffect, useEffectEvent, useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { strings } from "../strings.ts";

export const itemsOfChat = async (conversationId: string): Promise<number> => (await call("panel.list", { conversationId })).length;
/** Of all chats that go with the project, so also of archived ones and of those that a job had. */
export async function itemsOfProject(projectId: string): Promise<number> {
  const [current, archived, jobs] = await Promise.all([call("conversations.list", { projectId }), call("conversations.list", { projectId, archived: true }), call("jobs.list", {})]);
  const chats = new Set([...[...current, ...archived].map(({ id }) => id), ...jobs.flatMap((job) => (job.projectId === projectId ? [job.conversationId] : []))]);
  return (await Promise.all([...chats].map(itemsOfChat))).reduce((sum, count) => sum + count, 0);
}

/** What is about to be deleted, counted while `wanted`. Null until it is known, and nothing should be deleted before. If it cannot be known, the dialog closes. */
export function useItemCount(wanted: boolean, count: () => Promise<number>, onFailed: () => void): number | null {
  const [found, setFound] = useState<number | null>(null);
  const look = useEffectEvent(() => attempt(count));
  const failed = useEffectEvent(onFailed);
  useEffect(() => {
    if (!wanted) return;
    let here = true;
    void look().then((items) => { if (here) { if (items === undefined) failed(); else setFound(items); } });
    return () => { here = false; };
  }, [wanted]);
  return found;
}

export function KeepItems({ count, checked, onChange }: { count: number | null; checked: boolean; onChange: (checked: boolean) => void }) {
  if (!count) return null;
  return <label className="radio"><input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} /><span>{strings.items.keepInLibrary(count)}</span></label>;
}
