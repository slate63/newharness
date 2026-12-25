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
  /** No address was set where the server is started: people use whatever address of a home network leads here, or one set while the server runs. */
  homeNetwork: boolean;
  /** The https addresses at which a proxy in front of a server on a home network answers. Set by what looks after the address, and read at each request. */
  fronts?: () => readonly string[];
  countAddresses: boolean;
  /** Creates the first shared connection on a new server. */
  firstModel: { kind: string; address: string } | null;
  version: string;
  /** The image that a computer is told to run when it is added to this server. */
  runnerImage: string;
  /** The file that names the newest version. Null where the build has none; then there is no update check at all. */
  updateUrl: string | null;
  /** Limits for each person on a new server, until the administrator changes them. */
  firstLimits: Partial<ServerSettings["limits"]>;
  /** Also offers the services on the list that nobody has tried yet. */
  untriedServices?: boolean;
  /** The parts of the built-in shell, which interprets commands where the sandbox cannot run them. Null: there is none here. */
  engine?: { deno: string; folder: string; start: string } | null;
  /** How long a conversation is quiet before it is reviewed for things to remember. */
  idleReviewMs?: number;
  /** Makes a model's replies repeatable, for the scripted goals. */
  seed?: number;
  log: (line: string) => void;
};
