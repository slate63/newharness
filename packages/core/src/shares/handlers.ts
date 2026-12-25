import type { Share, ShareAudience } from "@newharness/protocol";
import { addressOf } from "../address/address.ts";
import { notFound, UserError } from "../errors.ts";
import { scriptsOffReason } from "../panel/frames.ts";
import type { Handlers, Services } from "../server/services.ts";
import { now } from "../storage/ids.ts";
import { pageScriptsAllowed } from "../web/policies.ts";
import { copyOf, packed, secretQuestion, secretsIn } from "./copy.ts";
import { hashOfSecret, newShareSecret, sharePath } from "./public.ts";
import { goOnWith, keepItem } from "./take.ts";
import { mostShares, notShared, sharesOf, type ShareStore, type StoredShare } from "./store.ts";

const day = 86_400_000;

/** While the administrator has not allowed sharing, nothing of it answers. What was shared before is kept, and works again afterwards. */
function mustBeOn(s: Pick<Services, "settings">): void {
  if (s.settings().sharing === "off") throw new UserError("refused", "Sharing is switched off on this server.");
}

/**
 * The share, if this person may see it now: it exists and has not ended, sharing is on, its owner's account is in use, and the person is its owner
 * or one of those it is for, with an account that is in use. Asked again each time something of it is opened.
 */
export function opensFor(s: Pick<Services, "settings" | "accounts">, store: ShareStore, id: string, userId: string): StoredShare | undefined {
  if (s.settings().sharing === "off") return undefined;
  const share = store.get(id);
  if (!share || (share.endsAt !== null && share.endsAt <= now())) return undefined;
  const [owner, viewer] = [s.accounts.user(share.ownerId), s.accounts.user(userId)];
  if (!owner || owner.disabled || !viewer || viewer.disabled) return undefined;
  return share.ownerId === userId || store.isFor(share, userId) ? share : undefined;
}
function ownShare(store: ShareStore, id: string, userId: string): StoredShare {
  const share = store.get(id);
  if (share?.ownerId !== userId) throw notShared();
  return share;
}
const described = (store: ShareStore, { ownerId: _owner, ...share }: StoredShare): Share => ({ ...share, people: store.people(share) });

/** The accounts a share is for, checked. None for one that is for everyone, or for whoever has its address. */
function chosen(s: Pick<Services, "accounts" | "settings">, userId: string, audience: ShareAudience): string[] {
  if (audience.to === "address" && s.settings().sharing !== "address") throw new UserError("refused", "This server gives out no address that anyone can open. Share with people who have an account here.");
  if (audience.to !== "people") return [];
  const people = [...new Set(audience.people)];
  for (const id of people) if (id === userId || s.accounts.user(id)?.disabled !== false) throw new UserError("invalid", "Choose people who have an account on this server.");
  return people;
}
const endOf = (days: number | null): string | null => (days === null ? null : new Date(Date.now() + days * day).toISOString());
/** What nobody has to sign in for must not stay open for ever. */
const mustEnd = (): UserError => new UserError("invalid", "An address for anyone must end. Choose 7, 30 or 90 days.");
/** The address itself, which only the person who made it gets, and only once. */
const addressWith = (s: Services, origin: string, secret: string | null): string | null => (secret === null ? null : `${addressOf(s).origin() ?? origin}${sharePath}${secret}`);
/** For the audit log, which never holds a title. */
const howMany = (audience: StoredShare["audience"], people: readonly string[]): string => (audience === "everyone" ? "with everyone on this server" : audience === "address" ? "with anyone who has its address" : `with ${people.length} ${people.length === 1 ? "person" : "people"}`);

/** Tells the pages of the owner and of those a share is, or was, for. */
export function tellShare(s: Pick<Services, "bus">, share: Pick<StoredShare, "ownerId" | "audience">, people: readonly string[], everyone = share.audience === "everyone"): void {
  if (everyone) { s.bus.toEveryone({ type: "shares.changed" }); return; }
  for (const userId of new Set([share.ownerId, ...people])) s.bus.toUser(userId, { type: "shares.changed" });
}
const peopleOf = (store: ShareStore, share: StoredShare): string[] => store.people(share).map(({ id }) => id);

export const shareHandlers: Handlers = {
  "people.list": {
    run: (_p, { user }, s) => {
      mustBeOn(s);
      return s.accounts.users().filter((each) => !each.disabled && each.id !== user.id).map(({ id, username }) => ({ id, name: username }));
    },
  },
  "shares.preview": {
    run: ({ conversationId, itemId }, { space }, s) => {
      mustBeOn(s);
      const copy = copyOf(s, space, conversationId, itemId);
      packed(copy);
      return { copy, secrets: secretsIn(copy) };
    },
  },
  "shares.list": { run: (_p, { user }, s) => { mustBeOn(s); const store = sharesOf(s); return store.ownedBy(user.id).map((share) => described(store, share)); } },
  "shares.withMe": { run: (_p, { user }, s) => { mustBeOn(s); return sharesOf(s).withMe(user.id); } },
  "shares.open": {
    run: ({ id }, { user }, s) => {
      mustBeOn(s);
      const store = sharesOf(s);
      const share = opensFor(s, store, id, user.id);
      if (!share) throw notShared();
      const copy = store.read(share);
      if (share.ownerId !== user.id && store.seen(share.id, user.id)) s.bus.toUser(user.id, { type: "shares.changed" });
      return { ...copy, revision: share.revision, endsAt: share.endsAt };
    },
  },
  "shares.frame": {
    run: ({ id, index, theme, scripts }, { user, browser, panelOrigin }, s) => {
      mustBeOn(s);
      const store = sharesOf(s);
      const share = opensFor(s, store, id, user.id);
      if (!share) throw notShared();
      const item = store.read(share).items[index];
      if (!item) throw notFound("side-panel item");
      // The address is the permission, so each time it is opened everything is asked again: what was withdrawn, has ended or is no longer for this person shows nothing.
      const load = () => {
        try {
          const still = opensFor(s, store, id, user.id);
          return still && store.read(still).items[index];
        } catch (error) { if (error instanceof UserError && error.code === "not-found") return undefined; throw error; }
      };
      // A page of somebody else runs its script only when the person asked for that, and only where the browser can keep it from sending anything.
      const token = s.frames.issue({ theme, mode: "show", scripts, load });
      const isPage = item.type === "html";
      const can = pageScriptsAllowed(browser);
      return { url: `${panelOrigin}/panel/${token}`, scripts: !isPage || (scripts && can), reason: isPage && !can ? scriptsOffReason : "" };
    },
  },
  "shares.create": {
    run: async ({ conversationId, itemId, audience, follows, days, despiteSecrets }, { user, space, origin }, s) => {
      mustBeOn(s);
      const store = sharesOf(s);
      const people = chosen(s, user.id, audience);
      if (audience.to === "address" && days === null) throw mustEnd();
      if (store.count(user.id) >= mostShares) throw new UserError("refused", "You share 100 things already. Withdraw one first.");
      const copy = copyOf(s, space, conversationId, itemId);
      const text = packed(copy);
      if (!despiteSecrets && secretsIn(copy).length) throw new UserError("refused", secretQuestion);
      const release = await s.disk.ensureRoom(user.id, Buffer.byteLength(text));
      try {
        const secret = audience.to === "address" ? newShareSecret() : null;
        const share = store.create({ ownerId: user.id, kind: copy.kind, conversationId, itemId: itemId ?? null, title: copy.title, audience: audience.to, follows, endsAt: endOf(days), secretHash: secret && hashOfSecret(secret) }, people, text);
        s.accounts.audit(user.username, share.kind === "chat" ? "shared a chat" : "shared an item", howMany(share.audience, people));
        tellShare(s, share, people);
        return { ...described(store, share), secret, address: addressWith(s, origin, secret) };
      } finally { release(); }
    },
  },
  "shares.update": {
    run: async ({ id, audience, follows, days, despiteSecrets }, { user, space, origin }, s) => {
      mustBeOn(s);
      const store = sharesOf(s);
      const share = ownShare(store, id, user.id);
      const before = peopleOf(store, share);
      // For everyone nobody is chosen, and the rows stay that say who opened it.
      const picked = audience && chosen(s, user.id, audience);
      const people = audience?.to === "people" ? picked : undefined;
      const isForAnyone = (audience?.to ?? share.audience) === "address";
      if (isForAnyone && (days === undefined ? share.endsAt : days) === null) throw mustEnd();
      const widens = audience !== undefined && (audience.to === "address" ? share.audience !== "address" : share.audience !== "everyone" && (audience.to === "everyone" || (people ?? []).some((each) => !before.includes(each))));
      // Following begins with a copy of what is there now, which is checked like the first one.
      const fresh = follows === true && !share.follows ? copyOf(s, space, share.conversationId, share.itemId ?? undefined) : undefined;
      const text = fresh && packed(fresh);
      // Somebody new is shown the copy that is there, unless a new one takes its place.
      if (!despiteSecrets && (fresh || widens) && secretsIn(fresh ?? store.read(share)).length) throw new UserError("refused", secretQuestion);
      const release = text === undefined ? () => {} : await s.disk.ensureRoom(user.id, Buffer.byteLength(text));
      try {
        // An address that is there stays, and is not shown again. One that is taken away never works again.
        const secret = isForAnyone && share.audience !== "address" ? newShareSecret() : null;
        const secretHash = secret !== null ? hashOfSecret(secret) : isForAnyone ? undefined : null;
        const next = store.change(share, { secretHash, title: fresh?.title, audience: audience?.to, follows, endsAt: days === undefined ? undefined : endOf(days) }, people, text);
        const after = peopleOf(store, next);
        if (audience) s.accounts.audit(user.username, next.kind === "chat" ? "changed who a shared chat is for" : "changed who a shared item is for", howMany(next.audience, after));
        tellShare(s, next, [...before, ...after], share.audience === "everyone" || next.audience === "everyone");
        return { ...described(store, next), secret, address: addressWith(s, origin, secret) };
      } finally { release(); }
    },
  },
  "shares.copy": {
    run: async ({ id }, { user, space }, s) => {
      mustBeOn(s);
      const store = sharesOf(s);
      const open = (): StoredShare => { const share = opensFor(s, store, id, user.id); if (!share) throw notShared(); return share; };
      const release = await s.disk.ensureRoom(user.id, open().bytes);
      try {
        // It can have been withdrawn while the room was counted.
        const share = open();
        const copy = store.read(share);
        if (share.ownerId !== user.id && store.seen(share.id, user.id)) s.bus.toUser(user.id, { type: "shares.changed" });
        if (copy.kind === "item") return keepItem(s, space, copy);
        const chat = goOnWith(s, user, space, copy);
        s.engine.announce(space, chat.id);
        return { conversationId: chat.id, itemId: null };
      } finally { release(); }
    },
  },
  "shares.withdraw": {
    run: ({ id }, { user }, s) => {
      mustBeOn(s);
      const store = sharesOf(s);
      const share = ownShare(store, id, user.id);
      const people = peopleOf(store, share);
      store.remove(share);
      s.accounts.audit(user.username, share.kind === "chat" ? "withdrew a shared chat" : "withdrew a shared item");
      tellShare(s, share, people);
      return {};
    },
  },
};
