import type { SkillScan } from "@newharness/protocol";
import { attempt } from "../state/calls.ts";
import { useProject } from "../state/projects.ts";
import { discardScan, installScan, skills } from "../state/skills.ts";
import { useStore } from "../state/store.ts";
import { strings } from "../strings.ts";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { formatTokens } from "../ui/format.ts";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { Cautions, Fact, Names } from "./facts.tsx";

const words = strings.skills;

/** Shown before anything is installed, wherever the skill came from. Closing it throws the upload away. */
export function ScanDialog() {
  const scan = useStore(skills, (state) => state.scan);
  return scan && <Scan key={scan.stagingId} scan={scan} />;
}

function Scan({ scan }: { scan: SkillScan & { projectId: string | null } }) {
  const project = useProject(scan.projectId);
  return (
    <Dialog wide title={words.scanTitle(scan.name)} onClose={discardScan}>
      <p className="help">{words.scanIntro}</p>
      {project && <Notice icon="folder">{words.toProject(project.name)}</Notice>}
      {scan.replaces && !project && <Notice tone="warn">{words.replaces}</Notice>}
      <p>{scan.description}</p>
      <Cautions heading="h3" skill={scan} />
      <dl className="facts-list">
        <Fact name={words.scripts}>{scan.scripts.length > 0 ? <Names list={scan.scripts} /> : words.noScripts}</Fact>
        <Fact name={words.tools}>{scan.tools.length > 0 ? <Names list={scan.tools} /> : words.noTools}</Fact>
        <Fact name={words.licence}>{scan.licence || words.noLicence}</Fact>
        <Fact name={words.size}>{words.tokens(formatTokens(scan.tokens))}</Fact>
        <Fact name={words.files}><Names list={scan.files} /></Fact>
      </dl>
      <section aria-label={words.instructions}>
        <h3>{words.instructions}</h3>
        <pre className="subject instructions" tabIndex={0}><code>{scan.instructions}</code></pre>
      </section>
      <div className="dialog-actions dialog-actions-stay">
        <Button onClick={discardScan}>{strings.cancel}</Button>
        <ActionButton look="primary" busyLabel={words.installing} action={() => attempt(() => installScan(scan))}>{scan.replaces && !project ? words.replace : words.install}</ActionButton>
      </div>
    </Dialog>
  );
}
