import type { UserSettings } from "@newharness/protocol";
import { noticesLackCertificate, prepareNotifications, useHostBlock } from "../host.ts";
import { attempt } from "../state/calls.ts";
import { SetupOffer } from "../setup/setup-offer.tsx";
import { chooseTheme, preferences, updatePreferences } from "../state/preferences.ts";
import { routeAddress } from "../state/route.ts";
import { unlockSound } from "../state/sound.ts";
import { useStore } from "../state/store.ts";
import { showToast } from "../state/toasts.ts";
import { strings } from "../strings.ts";
import { useDraft } from "../ui/draft.ts";
import { Switch, TextArea } from "../ui/field.tsx";
import { ActionButton, Loading, Notice } from "../ui/parts.tsx";
import { ThemeChoice } from "../ui/theme-choice.tsx";
import { AutoCompact } from "./auto-compact.tsx";
import { NewChats } from "./new-chats.tsx";
import { SpeakingAndListening } from "../voice/voice-settings.tsx";
import { Part } from "./part.tsx";

const words = strings.general;

export function GeneralSettings() {
  const settings = useStore(preferences, (state) => state.settings);
  return settings ? <GeneralForm settings={settings} /> : <Loading />;
}

function GeneralForm({ settings }: { settings: UserSettings }) {
  const [instructions, setInstructions] = useDraft(settings.instructions);
  const noHost = useHostBlock("notify");
  const noCertificate = noticesLackCertificate();
  // Chosen at another address, it can still be switched off here.
  const noNotifications = noHost ?? (noCertificate && !settings.notifications ? strings.notices.noCertificate : null);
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
      <Part plain title={strings.chats.newChats}>
        <NewChats />
      </Part>
      <Part plain title={words.compaction}>
        <AutoCompact />
      </Part>
      <Part title={strings.voice.settings} help={strings.voice.settingsHelp}>
        <SpeakingAndListening />
      </Part>
      <Part plain title={words.notifications}>
        <Switch label={words.notifications} help={noHost ?? words.notificationsHelp} blocked={noNotifications} checked={settings.notifications} onChange={setNotifications} />
        <Switch label={strings.notices.beginning} help={strings.notices.beginningHelp} checked={settings.noticeText} onChange={(noticeText) => attempt(() => updatePreferences({ noticeText }))} />
        <Switch label={strings.notices.sound} help={strings.notices.soundHelp} checked={settings.sound} onChange={(sound) => { if (sound) unlockSound(); return attempt(() => updatePreferences({ sound })); }} />
        {noCertificate && <Notice>{strings.notices.noCertificate}</Notice>}
        <a className="button button-small" href={routeAddress({ screen: "settings", section: "phone" })}>{strings.notices.otherDevices}</a>
      </Part>
    </>
  );
}
