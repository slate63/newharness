import { useEffect, useRef, type ReactNode } from "react";
import { ScreenHead } from "../conversation/conversation-screen.tsx";
import { routeAddress, type SettingsSection } from "../state/route.ts";
import { useFeature, useIsAdministrator } from "../state/server-info.ts";
import { strings } from "../strings.ts";
import { Notice } from "../ui/parts.tsx";
import { UsersSettings } from "../users/users-settings.tsx";
import { AccountSettings } from "./account.tsx";
import { ApiSettings } from "./api-settings.tsx";
import { AuditLog, ConnectionLog } from "./logs.tsx";
import { GeneralSettings } from "./general.tsx";
import { ModelSettings } from "./model-settings.tsx";
import { PartLevel } from "./part.tsx";
import { PermissionSettings } from "./permissions.tsx";
import { StorageSettings } from "./storage.tsx";
import { ServerSettingsScreen } from "./server-settings.tsx";

const words = strings.settings;

export function SettingsScreen({ section }: { section: SettingsSection }) {
  const administrator = useIsAdministrator();
  const nav = useRef<HTMLElement>(null);
  // On a narrow screen the sections are a row that scrolls sideways.
  useEffect(() => void nav.current?.querySelector("[aria-current]")?.scrollIntoView({ block: "nearest", inline: "center" }), [section]);
  const hasUsers = useFeature("users");
  const offered = { models: useFeature("models"), permissions: useFeature("tools"), account: useFeature("account"), privacy: useFeature("privacy"), storage: useFeature("account"), api: useFeature("api") };
  const own = (["general", "models", "permissions", "account", "privacy", "storage", "api"] as const).filter((each) => each === "general" || offered[each]);
  const screens: Record<SettingsSection, ReactNode> = {
    general: <GeneralSettings />, models: <ModelSettings />, permissions: <PermissionSettings />, account: <AccountSettings />, privacy: <ConnectionLog />, storage: <StorageSettings />, api: <ApiSettings />,
    users: administrator ? <UsersSettings /> : <Notice tone="warn">{words.notAllowed}</Notice>,
    server: administrator ? <ServerSettingsScreen /> : <Notice tone="warn">{words.notAllowed}</Notice>,
    audit: administrator ? <AuditLog /> : <Notice tone="warn">{words.notAllowed}</Notice>,
  };
  return (
    <>
      <ScreenHead title={words.title}><a className="button button-quiet button-small" href={routeAddress({ screen: "new" })}>{words.backToChat}</a></ScreenHead>
      <div className="settings">
        <nav ref={nav} className="settings-nav" aria-label={words.title}>
          <ul>{own.map((each) => <SectionLink key={each} section={each} current={section} />)}</ul>
          {administrator && (
            <>
              <h2 className="section-title">{words.administration}</h2>
              <ul>{(["users", "server", "audit"] as const).filter((each) => each !== "users" || hasUsers).map((each) => <SectionLink key={each} section={each} current={section} />)}</ul>
            </>
          )}
        </nav>
        <div className="settings-body" key={section}>
          <h2 className="settings-title">{words.sections[section]}</h2>
          <PartLevel value={3}>{screens[section]}</PartLevel>
        </div>
      </div>
    </>
  );
}

const SectionLink = ({ section, current }: { section: SettingsSection; current: SettingsSection }) => (
  <li><a className="side-link" href={routeAddress({ screen: "settings", section })} aria-current={section === current ? "page" : undefined}>{words.sections[section]}</a></li>
);
