/** Workspaces with commands that run on another computer now, and how many. There, nothing of the server's own files is mounted. */
const running = new Map<string, number>();
export const runsElsewhere = (workspaceId: string): boolean => running.has(workspaceId);
/** Counts until what it gives is called. */
export function countElsewhere(workspaceId: string): () => void {
  running.set(workspaceId, (running.get(workspaceId) ?? 0) + 1);
  let isOver = false;
  return () => {
    if (isOver) return;
    isOver = true;
    const left = (running.get(workspaceId) ?? 1) - 1;
    if (left) running.set(workspaceId, left); else running.delete(workspaceId);
  };
}
