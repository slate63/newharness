export const panel = {
  label: "Side panel", close: "Close the side panel", open: (count: number) => (count === 1 ? "1 item" : `${count} items`), openHint: "Show what was made in this conversation", items: "Made in this conversation", choose: (title: string) => `${title}. Choose another item`,
  resize: "Width of the side panel", resizeHint: "Drag to resize. Double-click for the usual width.", types: { markdown: "Document", code: "Code", html: "Page", svg: "Drawing", diagram: "Diagram", sheet: "Sheet", slides: "Slides" }, untitled: "Untitled",
  versions: "Versions", version: (index: number, total: number) => `${index} of ${total}`, versionOnly: (number: number) => `version ${number}`, older: "Older version", newer: "Newer version", oldest: "This is the first version.", newest: "This is the newest version.",
  earlier: (when: string) => `An earlier version, from ${when}.`, restore: "Make this the newest", showSource: "Source", showItem: "Show it", copy: "Copy its text", download: "Download", reload: "Reload",
  loading: "Opening", gone: "This item is no longer here.", silent: "This item did not finish loading. Reload it, or look at its source.", noScripts: "This page is shown without its scripts.", unreadable: "This item could not be read. Reload it, or look at its source.",
  noDrawing: "There is no drawing in this item. Its text is shown instead.",
} as const;
