import type { ExportFormat, PanelItem } from "@newharness/protocol";
import { type ComponentType, useState } from "react";
import { saveTicket, useHostBlock } from "../host.ts";
import { attempt, call } from "../state/calls.ts";
import { saveNow } from "../state/item-edits.ts";
import { serverInfo } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { useServerBlock } from "../ui/button.tsx";
import { MenuItem, Popover } from "../ui/popover.tsx";
import { type BrowserFormat, isServerFormat, waysOf } from "./download-ways.ts";
import { picturesFor } from "./hidden-frame.ts";
import { PageEntry, PngEntry, SvgEntry } from "./made-entries.tsx";
import { paperFor } from "./paper.ts";
import { entriesSaved } from "./page-store.ts";
import { TabLink } from "./tab-link.tsx";

const words = strings.items.download;
/** Without a version it is the newest one, also when that is only saved now. */
export type ItemParams = { conversationId: string; id: string; version?: number };

/** `start` closes the menu, saves what is being typed, does the work, and says so if it fails. An entry is drawn when the menu opens. */
export type EntryProps = { item: PanelItem; params: ItemParams; name: string; close: () => void; start: (work: () => Promise<void>) => void };
/** One line for each format that the browser makes. What stands here is in the menu. */
const inBrowser: Partial<Record<BrowserFormat, ComponentType<EntryProps>>> = {
  pdf: ({ params, name, close }) => <TabLink params={params} mode="print" hint={words.pdfHint} onOpen={close}>{name}</TabLink>,
  page: PageEntry,
  png: PngEntry,
  svg: SvgEntry,
};

/** A page takes along what was entered in it. */
async function saveSource(params: ItemParams, isPage: boolean): Promise<void> {
  if (isPage) await entriesSaved(params.id);
  saveTicket((await call("panel.download", { ...params, ...(isPage && { entered: true }) })).ticket);
}
async function saveExport(params: ItemParams, format: ExportFormat): Promise<void> {
  const { ticket, lost } = await call("panel.export", { ...params, format, paper: paperFor(navigator.language), ...await picturesFor(params, format) });
  saveTicket(ticket);
  if (lost.length) showToast("info", lost.join(" "));
}

export function DownloadMenu({ item, params }: { item: PanelItem; params: ItemParams }) {
  const [isBusy, setIsBusy] = useState(false);
  const away = useServerBlock();
  const noSaving = useHostBlock("save-file");
  const made = useStore(serverInfo, ({ info }) => info?.exports);
  const run = async (work: () => Promise<void>): Promise<void> => {
    setIsBusy(true);
    await attempt(async () => { await saveNow(item.id); await work(); });
    setIsBusy(false);
  };
  return (
    <>
      <Popover menu label={strings.panel.download} button={{ look: "quiet", small: true, className: "button-icon", "aria-label": strings.panel.download, hint: strings.panel.download, blocked: isBusy ? words.making : null, ...(isBusy ? { children: <span className="spinner" aria-hidden="true" /> } : { icon: "down" }) }}>
        {(close) => {
          const start = (work: () => Promise<void>): void => { close(); void run(work); };
          return waysOf(item.type, made ?? [], Object.keys(inBrowser)).map(({ way, name }) => {
            const Entry = inBrowser[way as BrowserFormat];
            if (Entry) return <Entry key={way} item={item} params={params} name={name} close={close} start={start} />;
            return <MenuItem key={way} blocked={away ?? noSaving} onSelect={() => start(() => (isServerFormat(way) ? saveExport(params, way) : saveSource(params, item.type === "html")))}>{name}</MenuItem>;
          });
        }}
      </Popover>
      <span className="visually-hidden" role="status">{isBusy && words.making}</span>
    </>
  );
}
