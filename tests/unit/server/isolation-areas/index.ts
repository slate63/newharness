import type { MethodName } from "../../../../packages/protocol/src/index.ts";
import type { TestClient } from "../../../fixtures/client.ts";
import type { TestServer } from "../../../fixtures/server.ts";
import { area as address } from "./address.ts";
import { area as chats } from "./chats.ts";
import { area as commands } from "./commands.ts";
import { area as comments } from "./comments.ts";
import { area as copies } from "./copies.ts";
import { area as desktop } from "./desktop.ts";
import { area as devices } from "./devices.ts";
import { area as factory } from "./factory.ts";
import { area as files } from "./files.ts";
import { area as folders } from "./folders.ts";
import { area as helpers } from "./helpers.ts";
import { area as hooks } from "./hooks.ts";
import { area as imports } from "./import.ts";
import { area as items } from "./items.ts";
import { area as languages } from "./languages.ts";
import { area as notices } from "./notices.ts";
import { area as offers } from "./offers.ts";
import { area as pictures } from "./pictures.ts";
import { area as plugins } from "./plugins.ts";
import { area as previews } from "./previews.ts";
import { area as pulls } from "./pulls.ts";
import { area as research } from "./research.ts";
import { area as reviews } from "./reviews.ts";
import { area as services } from "./services.ts";
import { area as shares } from "./shares.ts";
import { area as skillSources } from "./skill-sources.ts";
import { area as starts } from "./starts.ts";
import { area as terminals } from "./terminals.ts";
import { area as voice } from "./voice.ts";
import { area as web } from "./web.ts";
import { area as workfiles } from "./workfiles.ts";

/** The ids of what Ada owns, by name. The first ones are there before any area makes something. */
export type Made = Record<"user" | "project" | "projectFile" | "workspace" | "conversation" | "attachment" | "event" | "item" | "memory" | "modelConnection" | "connector" | "skill" | "schedule" | "job" | "session" | "apiKey", string> & Record<string, string>;

/** What one area adds to the test that one person can reach nothing of another's. */
export type IsolationArea = {
  /** Makes the things Ada owns in this area, with "zanzibar" in their text, and puts their ids into `made` under new names. */
  own: (ada: TestClient, made: Made, server: TestServer) => Promise<void>;
  /** What Bob tries, for every method that names something: its parameters with Ada's ids. Each one has to be refused. */
  attacks: (made: Made) => Partial<Record<MethodName, object>>;
  /** Methods that name nothing of anyone's: they answer only about the caller, or about what everyone shares. */
  ownOnly: MethodName[];
};

export const areas: Record<string, IsolationArea> = {
  notices, files, pictures, chats, import: imports, languages, web, research, services, commands, devices, items, shares, address, voice, workfiles, terminals, previews, comments, pulls, reviews, helpers, hooks, plugins, starts, copies, offers, folders, desktop, skillSources, factory,
};

/** Reading an id that nobody made fails, because an attack without an id is refused for the wrong reason. So does a name used twice. */
export function thingsMade(first: Record<string, string | undefined>): Made {
  const made = new Proxy<Record<string, string>>({}, {
    get: (ids, name) => {
      if (typeof name === "string" && !Object.hasOwn(ids, name)) throw new Error(`Nothing of Ada's was made under the name "${name}".`);
      return Reflect.get(ids, name) as unknown;
    },
    set: (ids, name, id) => {
      if (Object.hasOwn(ids, name)) throw new Error(`Two things of Ada's have the name "${String(name)}".`);
      if (typeof id !== "string" || !id) throw new Error(`"${String(name)}" has no id.`);
      return Reflect.set(ids, name, id);
    },
  });
  return Object.assign(made, first) as Made;
}

/** One list of attacks and one of the other methods, from all areas. A method that stands in two places is a mistake: one entry would hide the other. */
export function joinAreas(parts: Record<string, IsolationArea>, made: Made): { attacks: Partial<Record<MethodName, object>>; ownOnly: MethodName[] } {
  const attacks: Partial<Record<MethodName, object>> = {};
  const ownOnly: MethodName[] = [];
  const places = new Map<string, string>();
  for (const [name, area] of Object.entries(parts)) {
    const tried = area.attacks(made);
    for (const method of [...Object.keys(tried), ...area.ownOnly]) {
      const before = places.get(method);
      if (before !== undefined) throw new Error(`The method ${method} is listed twice: in ${before} and in ${name}.`);
      places.set(method, name);
    }
    Object.assign(attacks, tried);
    ownOnly.push(...area.ownOnly);
  }
  return { attacks, ownOnly };
}
