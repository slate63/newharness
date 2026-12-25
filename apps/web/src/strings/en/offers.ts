export const offers = {
  offer: "Offer to others", renew: "Change the offer", offerTitle: (name: string) => `Offer ${name} to others?`, renewTitle: (name: string) => `Change the offer of ${name}?`,
  helperText: "Others on this server can read this helper and add a copy of it. Its notes stay with you.", skillText: "Others on this server can read all files of this skill and add a copy of it.",
  later: "They get it as it is now. What you change later stays with you until you change the offer.", renewText: "Offers it as it is now. Whoever has a copy is told that a newer version is offered.",
  forAll: "For everybody on this server", forAllHelper: "It then stands in everyone's list, switched off, and nobody has to add it.", forAllSkill: "It is then offered also while sharing is switched off.", onlyForAll: "Sharing is switched off on this server, so it can only be offered to everybody.",
  send: "Offer", saved: (name: string) => `${name} is offered to others.`,
  mine: "What you offer", changedSince: "Changed since you offered it", everybody: "For everybody", since: (when: string) => `as it was ${when}`,
  withdraw: "Withdraw", withdrawOf: (name: string) => `Withdraw ${name}`, withdrawTitle: (name: string) => `Withdraw ${name}?`, withdrawText: "Nobody can add it any more. Copies that others added stay with them.", withdrawAll: "It goes from everyone's list. Copies that others added stay with them.",
  others: "Offered by others", by: (name: string) => `Offered by ${name}`, added: "Added", newer: "A newer version is offered", look: "Look at it", lookAt: (name: string) => `Look at ${name}`, lookNewer: "See what differs", lookNewerAt: (name: string) => `See what differs in ${name}`,
  helperIntro: (by: string) => `${by} wrote this. Read it before you add it. Your copy is yours: it does not change when the offer does.`,
  skillIntro: (by: string) => `${by} offers this. Check what it contains; the assistant will follow its instructions. Your copy is yours: it does not change when the offer does.`,
  newerIntro: "This replaces your copy, also what you changed in it.", notesStay: "Its notes stay.", differs: "What differs", same: "The text is the same as in your copy.", text: "The whole text", changes: { new: "New", changed: "Changed", removed: "Removed", same: "The same" }, fileGone: "This file is not in the newer version.",
  add: "Add a copy", take: "Take the newer version", taken: (name: string) => `${name} is added.`, renewed: (name: string) => `${name} is up to date.`, changedNow: "This offer changed. Look at it again.",
} as const;
