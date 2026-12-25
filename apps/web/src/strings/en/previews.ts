export const previews = {
  title: "Preview", open: "Preview", of: (name: string) => `Preview ${name}`,
  warning: "This page is made from files in the workspace. Never type a password here.",
  back: "Back", noBack: "This is the first page.", reload: "Reload", width: "Width of the page", widths: { phone: "Phone", tablet: "Tablet", full: "Full width" },
  fullWindow: "Full window", stop: "Stop", again: "Open it again", opening: "Opening the preview",
  gone: "This preview has ended. It belongs to the browser that opened it, and ends some time after the last page stopped showing it.",
  errors: (count: number) => (count === 1 ? "1 error" : `${count} errors`), warnings: (count: number) => (count === 1 ? "1 warning" : `${count} warnings`),
  below: "Pages this reply changed",
  show: "Show", hide: "Hide", reported: "What the page reported",
} as const;
