import type { UserSettings } from "@newharness/protocol";
import { useState } from "react";
import { prepareNotifications, useHostBlock } from "../host.ts";
import { attempt } from "../state/calls.ts";
import { SetupOffer } from "../setup/setup-offer.tsx";
import { preferences, updatePreferences } from "../state/preferences.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { SelectField, Switch, TextArea } from "../ui/field.tsx";
import { ActionButton, Loading } from "../ui/parts.tsx";
import { Part } from "./part.tsx";

const words = strings.general;
const shares = [50, 60, 70, 80, 90];
const themes: UserSettings["theme"][] = ["system", "light", "dark"];

export function GeneralSettings() {
  const settings = useStore(preferences, (state) => state.settings);
  return settings ? <GeneralForm settings={settings} /> : <Loading />;
}

function GeneralForm({ settings }: { settings: UserSettings }) {
  const [instructions, setInstructions] = useState(settings.instructions);
  const noNotifications = useHostBlock("notify");
  const changed = instructions !== settings.instructions;
  const setNotifications = (on: boolean): Promise<unknown> =>
    attempt(async () => {
      const problem = on ? await prepareNotifications() : null;
      if (problem) return showToast("error", problem);
      await updatePreferences({ notifications: on });
    });
  return (
    <>
      <SetupOffer place="settings" />
      <Part plain title={words.instructions}>
        <TextArea label={words.instructions} help={<>{words.instructionsHelp} {words.limit(instructions.length)}</>} rows={6} maxLength={20_000} value={instructions} onChange={setInstructions} />
        <div className="part-actions">
          <ActionButton look="primary" blocked={changed ? null : strings.saved} action={() => attempt(() => updatePreferences({ instructions }))}>{strings.save}</ActionButton>
          {changed && <span className="help">{strings.settings.unsaved}</span>}
        </div>
      </Part>
      <Part plain title={words.theme}>
        <SelectField label={words.theme} value={settings.theme} onChange={(value) => void attempt(() => updatePreferences({ theme: value as UserSettings["theme"] }))}>
          {themes.map((theme) => <option key={theme} value={theme}>{words.themes[theme]}</option>)}
        </SelectField>
      </Part>
      <Part plain title={words.compaction}>
        <Switch label={words.automatic} help={words.automaticHelp} checked={settings.compaction.automatic} onChange={(automatic) => attempt(() => updatePreferences({ compaction: { ...settings.compaction, automatic } }))} />
        {settings.compaction.automatic && (
          <SelectField label={words.at} help={words.atHelp} value={String(Math.round(settings.compaction.at * 100))} onChange={(value) => void attempt(() => updatePreferences({ compaction: { ...settings.compaction, at: Number(value) / 100 } }))}>
            {shares.map((share) => <option key={share} value={share}>{words.percent(share)}</option>)}
          </SelectField>
        )}
      </Part>
      <Part plain title={words.notifications}>
        <Switch label={words.notifications} help={noNotifications ?? words.notificationsHelp} blocked={noNotifications} checked={settings.notifications} onChange={setNotifications} />
      </Part>
    </>
  );
}
