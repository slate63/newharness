import type { PluginScan } from "@newharness/protocol";
import { useState } from "react";
import { discardPlugin, installPlugin, plugins } from "../state/plugins.ts";
import { useIsAdministrator } from "../state/server-info.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { useAttemptHere } from "../ui/attempt-here.tsx";
import { Button } from "../ui/button.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { Switch } from "../ui/field.tsx";
import { ActionButton, Notice } from "../ui/parts.tsx";
import { PluginParts } from "./plugin-parts.tsx";

const words = strings.plugins;

/** Shown before anything is installed, wherever the plugin came from. Closing it throws away what was fetched. */
export function PluginScanDialog() {
  const scan = useStore(plugins, (state) => state.scan);
  return scan && <Scan key={scan.stagingId} scan={scan} />;
}

function Scan({ scan }: { scan: PluginScan }) {
  const { stagingId, name, title, description, pluginVersion, from, commit, author, licence, warnings, parts, replaces } = scan;
  const before = useStore(plugins, ({ list }) => list?.find(({ id }) => id === replaces));
  const isAdministrator = useIsAdministrator();
  const [forAll, setForAll] = useState(before?.forAll ?? false);
  const [problem, attemptHere] = useAttemptHere();
  const isUpdate = replaces !== null && before?.forAll === forAll;
  const install = (): Promise<unknown> => attemptHere(async () => { await installPlugin(stagingId, forAll); showToast("info", words.done(name)); });
  const facts = [words.from(from), ...(commit ? [words.commit(commit.slice(0, 7))] : []), ...(author ? [words.by(author)] : []), licence ? words.licence(licence) : words.noLicence];
  return (
    <Dialog wide title={(isUpdate ? words.updateTitle : words.addTitle)(name, pluginVersion)} onClose={discardPlugin}>
      <p className="facts plugin-facts">{facts.map((fact) => <span key={fact}>{fact}</span>)}</p>
      {(description || title !== name) && <p>{[title === name ? "" : title, description].filter(Boolean).join(": ")}</p>}
      {isUpdate && <Notice>{words.updates}</Notice>}
      {warnings.map((warning) => <Notice key={warning} tone="warn">{warning}</Notice>)}
      <PluginParts parts={parts} of={{ stagingId }} heading="h3" change={replaces !== null} />
      {isAdministrator && !before && <Switch label={words.forAll} help={words.forAllHelp} checked={forAll} onChange={setForAll} />}
      {problem}
      <div className="dialog-actions dialog-actions-stay">
        <Button onClick={discardPlugin}>{strings.cancel}</Button>
        <ActionButton look="primary" busyLabel={words.installing} action={install}>{isUpdate ? words.update : words.install}</ActionButton>
      </div>
    </Dialog>
  );
}
