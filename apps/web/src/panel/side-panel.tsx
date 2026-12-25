import { useEffect, useRef, useState, type ReactNode } from "react";
import { FilesPanel } from "../files/files-panel.tsx";
import { Performance } from "../conversation/performance.tsx";
import { PullPanel } from "../pulls/pull-panel.tsx";
import { ReviewPanel } from "../reviews/review-panel.tsx";
import { Toasts } from "../shell/status.tsx";
import { openConversation } from "../state/open-conversation.ts";
import { useStore } from "../state/store.ts";
import { closePanel, setPanelWidth, view, type PanelKind } from "../state/view.ts";
import { strings } from "../strings.ts";
import { IconButton } from "../ui/button.tsx";
import { isRightToLeft } from "../ui/direction.ts";
import { ChangesPanel } from "./changes-panel.tsx";
import { FilePanel } from "./file-panel.tsx";
import { ItemPanel } from "./item-panel.tsx";
import { PreviewPanel } from "./preview-panel.tsx";
import { TerminalPanel } from "./terminal-panel.tsx";
import { clampPanel, largestPanel, resizeByKey, smallestPanel } from "./size.ts";

const words = strings.panel;

const panels: Record<PanelKind, (props: { conversationId: string }) => ReactNode> = {
  performance: PerformancePanel,
  items: ItemPanel,
  changes: ChangesPanel,
  files: FilesPanel,
  workspace: FilePanel,
  pull: PullPanel,
  preview: PreviewPanel,
  review: ReviewPanel,
  terminal: TerminalPanel,
};

/** The place beside the conversation. On a phone it covers the page, so the focus moves into it. */
export function SidePanel({ kind, conversationId, sheet, inert }: { kind: PanelKind; conversationId: string; sheet: boolean; inert: boolean }) {
  const element = useRef<HTMLElement>(null);
  const Panel = panels[kind];
  useEffect(() => {
    if (sheet) element.current?.focus();
  }, [sheet, kind]);
  return (
    <aside
      ref={element} className="panel" tabIndex={-1} aria-label={words.label} inert={inert}
      onKeyDown={(event) => { if (event.key === "Escape" && !event.defaultPrevented && !(event.target as Element).closest("[popover], dialog, .text-editor, .terminal-place")) closePanel(); }}
    >
      {!sheet && <Divider panel={element} />}
      {sheet && <Toasts />}
      <Panel conversationId={conversationId} />
    </aside>
  );
}

export function PanelHead({ children }: { children: ReactNode }) {
  return <header className="screen-head panel-head">{children}<IconButton icon="close" label={words.close} onClick={closePanel} /></header>;
}

function PerformancePanel({ conversationId: id }: { conversationId: string }) {
  // Measured again each time a reply is added.
  const version = useStore(openConversation, (state) => state.current?.events.at(-1)?.id ?? "");
  return <><PanelHead><h2>{strings.performance.title}</h2></PanelHead><div className="panel-body"><Performance id={id} version={version} /></div></>;
}

/** The panel's width, and what it shares with the conversation. */
function measure(panel: HTMLElement | null): { width: number; available: number } {
  const width = panel?.offsetWidth ?? smallestPanel;
  return { width, available: width + (document.getElementById("main")?.offsetWidth ?? 0) };
}

/** Dragged by pointer or moved with the arrow keys. A double click brings back the usual width. */
function Divider({ panel }: { panel: { current: HTMLElement | null } }) {
  const chosen = useStore(view, (state) => state.panelWidth);
  const [dragging, setDragging] = useState(false);
  const [bounds, setBounds] = useState({ width: 0, available: 0 });
  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setBounds(measure(element)));
    observer.observe(element);
    return () => observer.disconnect();
  }, [panel]);
  return (
    <div
      className={dragging ? "divider divider-active" : "divider"} role="separator" aria-orientation="vertical" aria-label={words.resize} title={words.resizeHint} tabIndex={0}
      aria-valuenow={bounds.width} aria-valuemin={smallestPanel} aria-valuemax={largestPanel(bounds.available)}
      onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); setDragging(true); }}
      onPointerMove={(event) => { if (dragging) setPanelWidth(clampPanel(isRightToLeft() ? event.clientX : innerWidth - event.clientX, measure(panel.current).available)); }}
      onPointerUp={() => setDragging(false)} onPointerCancel={() => setDragging(false)}
      onDoubleClick={() => setPanelWidth(null)}
      onKeyDown={(event) => {
        const { width, available } = measure(panel.current);
        const next = resizeByKey(event.key, chosen ?? width, available, isRightToLeft());
        if (next === null) return;
        event.preventDefault();
        setPanelWidth(next);
      }}
    />
  );
}
