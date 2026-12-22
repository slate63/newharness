import type { CatalogueModel, Download } from "@newharness/protocol";
import { useEffect, useState } from "react";
import { attempt, call } from "../state/calls.ts";
import { dropDownload, loadDownloads, models, putDownload } from "../state/models.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { TextField } from "../ui/field.tsx";
import { formatBytes } from "../ui/format.ts";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";

const words = strings.models;
const tones = { fits: "ok", tight: "warn", "too big": "danger", "not measured": "plain" } as const;

export function FitBadge({ fit }: { fit: CatalogueModel["fit"] }) {
  return <Badge tone={tones[fit.label]} hint={words.fitDetail(formatBytes(fit.needBytes), formatBytes(fit.budgetBytes))}>{words.fit[fit.label]}</Badge>;
}

/** Models that can be fetched, each with its size, licence and fit in view before the button. */
export function Catalogue({ onlyMain = false }: { onlyMain?: boolean }) {
  const { catalogue, downloads } = useStore(models);
  const [asking, setAsking] = useState<CatalogueModel | null>(null);
  useEffect(() => void attempt(loadDownloads), []);
  if (!catalogue) return <Loading />;
  const list = onlyMain ? catalogue.filter((model) => model.roles.includes("main")) : catalogue;
  return (
    <>
      <DownloadList />
      {list.length === 0 && <p className="empty">{words.noCatalogue}</p>}
      <ul className="rows">
        {list.map((model) => {
          const running = downloads.some((download) => download.file === model.file && download.state !== "done");
          return (
            <li key={model.id} className="row-card">
              <div className="row-main">
                <h3>{model.name}</h3>
                <p className="facts"><span>{model.publisher}</span><span>{formatBytes(model.bytes)}</span><span>{model.quantisation}</span><LicenceLink model={model} /></p>
                <p className="badges">
                  <FitBadge fit={model.fit} />
                  <Badge>{model.agentTier ? words.tiers.agent : model.chatTier ? words.tiers.chat : words.tiers.none}</Badge>
                  {!model.licence.commercial && <Badge tone="warn">{words.noCommercial}</Badge>}
                </p>
              </div>
              {model.installed ? <Badge tone="ok">{words.installed}</Badge> : <Button small needsServer blocked={running ? words.states.running : null} onClick={() => setAsking(model)}>{words.download}</Button>}
            </li>
          );
        })}
      </ul>
      {asking && <DownloadDialog model={asking} onClose={() => setAsking(null)} />}
    </>
  );
}

const LicenceLink = ({ model }: { model: CatalogueModel }) => <a href={model.licence.url} target="_blank" rel="noopener noreferrer">{words.licence(model.licence.id)}</a>;

function DownloadDialog({ model, onClose }: { model: CatalogueModel; onClose: () => void }) {
  const [token, setToken] = useState("");
  const start = (): Promise<unknown> =>
    attempt(async () => {
      putDownload(await call("models.download", { catalogueId: model.id, ...(token.trim() && { token: token.trim() }) }));
      onClose();
    });
  return (
    <Dialog title={words.downloadTitle(model.name)} onClose={onClose}>
      <dl className="facts-list">
        <div><dt>{words.size}</dt><dd>{formatBytes(model.bytes)}</dd></div>
        <div><dt>{words.licenceLabel}</dt><dd><LicenceLink model={model} /> ({model.licence.commercial ? words.commercial : words.noCommercial})</dd></div>
        <div><dt>{words.fitLabel}</dt><dd><FitBadge fit={model.fit} /> {words.fitDetail(formatBytes(model.fit.needBytes), formatBytes(model.fit.budgetBytes))}</dd></div>
        <div><dt>{words.from}</dt><dd>huggingface.co/{model.repository}</dd></div>
      </dl>
      {model.fit.label === "too big" && <Notice tone="warn">{words.tooBig}</Notice>}
      {model.fit.label === "tight" && <Notice tone="warn">{words.tight}</Notice>}
      <Notice icon="network">{words.catalogueHelp}</Notice>
      <TextField label={words.token} type="password" autoComplete="off" value={token} onChange={setToken} maxLength={300} help={words.tokenHelp} />
      <div className="dialog-actions">
        <Button onClick={onClose}>{strings.cancel}</Button>
        <ActionButton look="primary" action={start}>{words.download}</ActionButton>
      </div>
    </Dialog>
  );
}

export function DownloadList() {
  const downloads = useStore(models, (state) => state.downloads);
  const active = downloads.filter((download) => download.state !== "done");
  if (active.length === 0) return null;
  return (
    <section className="downloads" aria-label={words.downloads}>
      <h3>{words.downloads}</h3>
      <ul className="rows">{active.map((download) => <DownloadRow key={download.id} download={download} />)}</ul>
    </section>
  );
}

function DownloadRow({ download }: { download: Download }) {
  const { id, file, bytes, received, state, problem } = download;
  const source = useStore(models, (all) => all.catalogue?.find((model) => model.file === file) ?? null);
  const cancel = (remove: boolean) => (): Promise<unknown> =>
    attempt(async () => {
      await call("models.cancelDownload", { id, remove });
      if (remove) dropDownload(id);
    });
  const resume = (): Promise<unknown> => attempt(async () => source && putDownload(await call("models.download", { catalogueId: source.id })));
  return (
    <li className="row-card">
      <div className="row-main">
        <p className="download-name">{source?.name ?? file} <Badge tone={state === "failed" ? "danger" : "plain"}>{words.states[state]}</Badge></p>
        <progress value={received} max={bytes || 1} aria-label={source?.name ?? file} />
        <p className="help">{words.progress(formatBytes(received), formatBytes(bytes))}</p>
        {problem && <p className="problem">{problem}</p>}
      </div>
      <div className="row-actions">
        {state === "running" && <ActionButton small action={cancel(false)}>{words.pause}</ActionButton>}
        {(state === "paused" || state === "failed") && <ActionButton small blocked={source ? null : words.resumeUnknown} action={resume}>{words.resume}</ActionButton>}
        <ActionButton small action={cancel(true)}>{words.cancelRemove}</ActionButton>
      </div>
    </li>
  );
}
