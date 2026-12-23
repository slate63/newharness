import type { ServerSettings } from "@newharness/protocol";
import type { DatabaseConfig } from "./storage/database-config.ts";

/** Where a core lives. Built by whatever hosts it; the core reads no environment variables itself. */
export type CoreConfig = {
  /** Everything but tables: files, keys and skills. */
  dataDir: string;
  database: DatabaseConfig;
  workspacesDir: string;
  /** Private sockets shared with the network helper. */
  runDir: string;
  /** Where the administrator mounts folders of the machine that can be offered to people. It need not exist. */
  offeredDir: string;
  /** Everything of the server's own that must never be offered: its folders, and the key and password files it was given. */
  ownPlaces: string[];
  webDir: string;
  skillsDir: string;
  /** The administration guide, which the assistant can look things up in. */
  guideFile: string;
  origin: string;
  panelOrigin: string;
  /** No address was set: people use whatever address of a home network leads here, without encryption. */
  homeNetwork: boolean;
  countAddresses: boolean;
  /** Creates the first shared connection on a new server. */
  firstModel: { kind: string; address: string } | null;
  version: string;
  /** The file that names the newest version. Null where the build has none; then there is no update check at all. */
  updateUrl: string | null;
  /** Limits for each person on a new server, until the administrator changes them. */
  firstLimits: Partial<ServerSettings["limits"]>;
  /** Also offers the services on the list that nobody has tried yet. */
  untriedServices?: boolean;
  /** How long a conversation is quiet before it is reviewed for things to remember. */
  idleReviewMs?: number;
  /** Makes a model's replies repeatable, for the scripted goals. */
  seed?: number;
  log: (line: string) => void;
};
