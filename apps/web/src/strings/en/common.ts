/** Words that every screen shares. They stand at the top of `strings`, without a name in front. */
export const common = {
  app: "NewHarness",
  close: "Close", cancel: "Cancel", save: "Save", saving: "Saving", saved: "Saved", remove: "Remove", retry: "Try again", copy: "Copy", copied: "Copied",
  loading: "Loading", loadMore: "Load more", back: "Back", yes: "Yes", no: "No", on: "On", off: "Off", dismiss: "Dismiss", edit: "Edit", open: "Open",
  unsaved: { title: "Close without saving?", text: "What you entered here is not kept.", action: "Close it" },
  skipToContent: "Skip to the conversation",
} as const;
