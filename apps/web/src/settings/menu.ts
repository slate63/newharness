import type { Route, SettingsSection } from "../state/route.ts";
import { strings } from "../strings.ts";
import type { IconName } from "../ui/icons.tsx";

/** Everything the settings menu holds, in its order. `feature` is what the server has to offer for the entry to show. */
type Entry = { key: string; icon: IconName; label: string; to: Route; feature?: string };
export type EntryKey = SettingsSection | "skills" | "connectors" | "memory" | "workspaces" | "jobs";
export type MenuEntry = Entry & { key: EntryKey };
export type MenuGroup = { key: "assistant" | "yours" | "administration"; entries: MenuEntry[] };

const { sections } = strings.settings;
const section = (key: SettingsSection, icon: IconName, feature?: string): MenuEntry => ({ key, icon, label: sections[key], to: { screen: "settings", section: key }, ...(feature !== undefined && { feature }) });

const groups: MenuGroup[] = [
  {
    key: "assistant",
    entries: [
      { key: "skills", icon: "skill", label: strings.menu.skills, to: { screen: "skills", id: null }, feature: "skills" },
      section("helpers", "agent", "agent"),
      section("hooks", "pin", "agent"),
      section("plugins", "box", "skills"),
      { key: "connectors", icon: "connector", label: strings.connectors.title, to: { screen: "connectors", id: null }, feature: "connectors" },
      { key: "memory", icon: "memory", label: strings.memory.title, to: { screen: "memory" }, feature: "memory" },
      { key: "workspaces", icon: "box", label: strings.workspaces.title, to: { screen: "workspaces", id: null }, feature: "agent" },
      { key: "jobs", icon: "clock", label: strings.jobs.screen, to: { screen: "jobs" }, feature: "jobs" },
    ],
  },
  {
    key: "yours",
    entries: [section("general", "settings"), section("phone", "bell"), section("models", "chip", "models"), section("permissions", "shield", "tools"), section("git-hosts", "branch", "agent"), section("account", "person", "account"), section("privacy", "lock", "privacy"), section("storage", "disk", "account"), section("computers", "network", "devices"), section("api", "link", "api")],
  },
  { key: "administration", entries: [section("users", "people", "users"), section("server", "server"), section("address", "globe"), section("audit", "list")] },
];

/** The groups with something to show this person. `computers` says whether there are any for them, or they may add one. */
export function menuGroups(features: readonly string[], administrator: boolean, computers: boolean): MenuGroup[] {
  return groups
    .filter((group) => group.key !== "administration" || administrator)
    .map((group) => ({ ...group, entries: group.entries.filter(({ key, feature }) => (feature === undefined || features.includes(feature)) && (key !== "computers" || computers)) }))
    .filter((group) => group.entries.length > 0);
}

/** The entry a screen belongs to: null for the menu itself, undefined for a screen outside the settings. */
export function entryOf(route: Route): EntryKey | null | undefined {
  switch (route.screen) {
    case "settings": return route.section;
    case "skills": case "connectors": case "memory": case "workspaces": case "jobs": return route.screen;
    case "pull": case "review": return "workspaces";
    default: return undefined;
  }
}
