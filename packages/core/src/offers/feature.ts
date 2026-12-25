import type { FeatureModule } from "../feature.ts";
import { helpersOf } from "../helpers/own.ts";
import { Offers } from "./offers.ts";

/** Copies of a helper or a skill that a person offers to the others who have an account here. */
export const offersFeature: FeatureModule = {
  name: "offers",
  create: (services) => {
    const { bus, accounts, skills } = services;
    const offers = new Offers(services);
    const own = helpersOf(services);
    own.sources.push({ source: "everyone", list: (space) => offers.forAll(space.id) });
    own.offered = (space, id) => offers.hashFor(space.id, id);
    skills.offered = (space, id) => offers.hashFor(space.id, id);
    /** What is offered shows among everybody's helpers, and at the copies they have. */
    const tell = (): void => { for (const type of ["offers.changed", "helpers.changed", "skills.changed"] as const) bus.toEveryone({ type }); };
    return {
      handlers: {
        "offers.list": { run: (_p, { space }) => offers.list(space) },
        "offers.read": { run: ({ id }, { space }) => offers.read(space, id) },
        "offers.save": {
          run: async (given, { user, space }) => {
            const offer = await offers.save(space, user.role === "administrator", given);
            accounts.audit(user.username, `offered a ${offer.kind}`, offer.forAll ? "to everybody on this server" : "to the others on this server");
            tell();
            return offer;
          },
        },
        "offers.withdraw": {
          run: ({ id }, { user, space }) => {
            const { kind } = offers.withdraw(space, id);
            accounts.audit(user.username, `withdrew an offered ${kind}`);
            tell();
            return {};
          },
        },
        "offers.add": {
          // A skill can bring scripts, so it needs what installing one needs.
          sensitive: ({ id }) => offers.isSkill(id),
          run: async ({ id, hash }, { space }) => {
            const kind = await offers.add(space, id, hash);
            for (const type of ["offers.changed", kind === "helper" ? "helpers.changed" : "skills.changed"] as const) bus.toUser(space.id, { type });
            return {};
          },
        },
      },
      remove: (userId) => { if (offers.removeOwner(userId)) tell(); },
    };
  },
};
