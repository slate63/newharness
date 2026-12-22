import type { UserSettings } from "@newharness/protocol";
import { prepareNotifications, useHostBlock } from "../host.ts";
import { attempt } from "../state/calls.ts";
import { SetupOffer } from "../setup/setup-offer.tsx";
import { chooseTheme, preferences, updatePreferences } from "../state/preferences.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { useDraft } from "../ui/draft.ts";
import { Switch, TextArea } from "../ui/field.tsx";
import { ActionButton, Loading } from "../ui/parts.tsx";
import { ThemeChoice } from "../ui/theme-choice.tsx";
import { AutoCompact } from "./auto-compact.tsx";
import { Part } from "./part.tsx";

const words = strings.general;

export function GeneralSettings() {
  const settings = useStore(preferences, (state) => state.settings);
  return settings ? <GeneralForm settings={settings} /> : <Loading />;
}

function GeneralForm({ settings }: { settings: UserSettings }) {
  const [instructions, setInstructions] = useDraft(settings.instructions);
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
      <Part title={words.theme} help={words.themeHelp}><ThemeChoice onChoose={(theme) => void attempt(() => chooseTheme(theme))} /></Part>
      <Part plain title={words.instructions}>
        <TextArea label={words.instructions} help={<>{words.instructionsHelp} {words.limit(instructions.length)}</>} rows={6} maxLength={20_000} value={instructions} onChange={setInstructions} />
        <div className="part-actions">
          <ActionButton look="primary" blocked={changed ? null : strings.saved} action={() => attempt(() => updatePreferences({ instructions }))}>{strings.save}</ActionButton>
          {changed && <span className="help">{strings.settings.unsaved}</span>}
        </div>
      </Part>
      <Part plain title={words.compaction}>
        <AutoCompact />
      </Part>
      <Part plain title={words.notifications}>
        <Switch label={words.notifications} help={noNotifications ?? words.notificationsHelp} blocked={noNotifications} checked={settings.notifications} onChange={setNotifications} />
      </Part>
    </>
  );
}
