import type { ReactNode } from "react";
import { AddressScreen } from "../address/address-screen.tsx";
import { PluginsScreen } from "../plugins/plugins-screen.tsx";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { HelpersScreen } from "../helpers/helpers-screen.tsx";
import { HooksScreen } from "../hooks/hooks-screen.tsx";
import type { SettingsSection } from "../state/route.ts";
import { useIsAdministrator } from "../state/server-info.ts";
import { strings } from "../strings.ts";
import { Notice } from "../ui/parts.tsx";
import { UsersSettings } from "../users/users-settings.tsx";
import { AccountSettings } from "./account.tsx";
import { ApiSettings } from "./api-settings.tsx";
import { ComputerSettings } from "./computers.tsx";
import { AuditLog, ConnectionLog } from "./logs.tsx";
import { GeneralSettings } from "./general.tsx";
import { GitHostSettings } from "./git-hosts.tsx";
import { ModelSettings } from "./model-settings.tsx";
import { PermissionSettings } from "./permissions.tsx";
import { PhoneSettings } from "./phone-settings.tsx";
import { StorageSettings } from "./storage.tsx";
import { ServerSettingsScreen } from "./server-settings.tsx";

const words = strings.settings;

export function SettingsScreen({ section }: { section: SettingsSection }) {
  const administrator = useIsAdministrator();
  const screens: Record<SettingsSection, ReactNode> = {
    helpers: <HelpersScreen />, hooks: <HooksScreen />, plugins: <PluginsScreen />, general: <GeneralSettings />, phone: <PhoneSettings />, models: <ModelSettings />, permissions: <PermissionSettings />, "git-hosts": <GitHostSettings />, account: <AccountSettings />, privacy: <ConnectionLog />, storage: <StorageSettings />, api: <ApiSettings />, computers: <ComputerSettings />,
    users: administrator ? <UsersSettings /> : <Notice tone="warn">{words.notAllowed}</Notice>,
    server: administrator ? <ServerSettingsScreen /> : <Notice tone="warn">{words.notAllowed}</Notice>,
    address: administrator ? <AddressScreen /> : <Notice tone="warn">{words.notAllowed}</Notice>,
    audit: administrator ? <AuditLog /> : <Notice tone="warn">{words.notAllowed}</Notice>,
  };
  return (
    <>
      <ScreenHead title={words.sections[section]} />
      <div className="settings-body" key={section}>{screens[section]}</div>
    </>
  );
}
