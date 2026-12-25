import type { SkillOrigin, SkillScan } from "@newharness/protocol";
import { useState } from "react";
import { openInBrowser, useHostBlock } from "../host.ts";
import { attempt, call, explain } from "../state/calls.ts";
import { sourceName } from "../state/skill-sources.ts";
import { projects, useProject } from "../state/projects.ts";
import { discardScan, installScan, reviewFetched, skills } from "../state/skills.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { SelectField } from "../ui/field.tsx";
import { formatFull, formatTokens } from "../ui/format.ts";
import { ActionButton, Badge, Loading, Notice } from "../ui/parts.tsx";
import { Cautions, Fact, Names } from "./facts.tsx";

const words = strings.skills, more = strings.skillSources;

/** Shown before anything is installed, wherever the skill came from. Closing it throws the upload away. */
export function ScanDialog() {
  const scan = useStore(skills, (state) => state.scan);
  return scan && <Scan key={scan.stagingId} scan={scan} />;
}

function Scan({ scan }: { scan: SkillScan & { projectId: string | null } }) {
  const { origin, updates, changes } = scan;
  const [projectId, setProjectId] = useState(scan.projectId);
  const project = useProject(projectId);
  const places = useStore(projects, ({ list }) => list) ?? [];
  // The check compares with the skill for all conversations, or with the one that is updated.
  const replaces = scan.replaces && (updates !== null || projectId === null);
  const isUpdate = updates !== null;
  return (
    <Dialog wide title={isUpdate ? more.updateTitle(scan.name) : words.scanTitle(scan.name)} onClose={discardScan}>
      <p className="help">{isUpdate ? more.updateIntro : words.scanIntro}</p>
      {origin && <p>{more.trust}</p>}
      {project && <Notice icon="folder">{words.toProject(project.name)}</Notice>}
      {replaces && !isUpdate && <Notice tone="warn">{words.replaces}{scan.replacedOrigin && !origin && ` ${more.forgets(sourceName(scan.replacedOrigin))}`}</Notice>}
      <p>{scan.description}</p>
      <Cautions heading="h3" skill={scan} />
      {origin && <OriginFacts origin={origin} />}
      {scan.licenceAdded && <p className="help">{more.licenceAdded}</p>}
      <dl className="facts-list">
        <Fact name={words.scripts}>{scan.scripts.length > 0 ? <Names list={scan.scripts} /> : words.noScripts}</Fact>
        <Fact name={words.tools}>{scan.tools.length > 0 ? <Names list={scan.tools} /> : words.noTools}</Fact>
        <Fact name={words.licence}>{scan.licence || (scan.licenceAdded ? more.inLicenceFile : words.noLicence)}</Fact>
        <Fact name={words.size}>{words.tokens(formatTokens(scan.tokens))}</Fact>
      </dl>
      {replaces && changes && (
        <section aria-label={more.changes}>
          <h3>{more.changes}</h3>
          {changes.length === 0 ? <p className="help">{more.noChanges}</p> : changes.map(({ path, state }) => <StagedFile key={path} stagingId={scan.stagingId} path={path} state={state} />)}
        </section>
      )}
      <section aria-label={words.instructions}>
        <h3>{words.instructions}</h3>
        <pre className="subject instructions" tabIndex={0}><code>{scan.instructions}</code></pre>
      </section>
      <section aria-label={words.files}>
        <h3>{words.files} <Badge>{scan.files.length}</Badge></h3>
        {scan.files.map((path) => <StagedFile key={path} stagingId={scan.stagingId} path={path} />)}
      </section>
      {origin && !isUpdate && places.length > 0 && (
        <SelectField label={more.place} value={projectId ?? ""} onChange={(id) => setProjectId(id || null)}>
          <option value="">{more.everywhere}</option>
          {places.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </SelectField>
      )}
      {updates !== null && origin?.picked != null && <p><ActionButton look="quiet" busyLabel={more.looking} action={() => attempt(() => reviewFetched({ from: "installed", skillId: updates, newest: true }, scan.projectId))}>{more.followAuthor}</ActionButton></p>}
      <div className="dialog-actions dialog-actions-stay">
        <Button onClick={discardScan}>{strings.cancel}</Button>
        <ActionButton look="primary" busyLabel={isUpdate ? more.updating : words.installing} action={() => attempt(() => installScan({ ...scan, projectId }))}>{isUpdate ? more.update : replaces ? words.replace : words.install}</ActionButton>
      </div>
    </Dialog>
  );
}

/** Where a fetched skill comes from. The repository stands beside its name, because anyone can give a skill any name. */
export function OriginFacts({ origin }: { origin: SkillOrigin }) {
  const noBrowser = useHostBlock("open-browser");
  return (
    <dl className="facts-list">
      <Fact name={more.repository}>{sourceName(origin)}{origin.folder && <> <code>{origin.folder}</code></>} <Button small look="quiet" icon="link" blocked={noBrowser} onClick={() => openInBrowser(`${origin.address}/${origin.repository}`)}>{more.openRepository}</Button></Fact>
      <Fact name={more.author}>{origin.repository.split("/")[0]}</Fact>
      <Fact name={more.version}><span className="mono">{more.versionOf(origin.commit.slice(0, 12), origin.ref)}</span></Fact>
      <Fact name={more.fetched}>{formatFull(origin.at)}</Fact>
    </dl>
  );
}

/** One file, read from the server when it is opened. With a `state`, both texts where there are two. It is only ever shown as plain text. */
function StagedFile({ stagingId, path, state }: { stagingId: string; path: string; state?: "new" | "changed" | "removed" }) {
  const [shown, setShown] = useState<{ text: string | null; before: string | null } | { problem: string } | null>(null);
  const [asked, setAsked] = useState(false);
  const load = (): void => {
    if (asked) return;
    setAsked(true);
    call("skills.stagedFile", { stagingId, path }).then(setShown, (error: unknown) => { setShown({ problem: explain(error) }); setAsked(false); });
  };
  const part = (text: string | null, title?: string) => <>{title && <p className="help">{title}</p>}{text === null ? <p className="help">{words.binary}</p> : <pre className="subject" tabIndex={0}><code>{text}</code></pre>}</>;
  return (
    <details className="file" onToggle={(event) => { if (event.currentTarget.open) load(); }}>
      <summary><code>{path}</code>{state && <> <Badge tone={state === "removed" ? "warn" : "plain"}>{more.changeOf[state]}</Badge></>}</summary>
      {!shown ? <Loading /> : "problem" in shown ? <Notice tone="error">{shown.problem}</Notice> : (
        <>
          {(state === "changed" || state === "removed") && part(shown.before, more.before)}
          {state !== "removed" && part(shown.text, state === "changed" ? more.after : undefined)}
        </>
      )}
    </details>
  );
}
