export const pictures = {
  /** Followed by `downloadIt` where there is a download. A file attached to a message has none. */
  tooLarge: (width: string, height: string) => `Too large to show here: ${width} × ${height}.`, notShown: "This picture cannot be shown.", downloadIt: "Download it.",
  stop: "Stop", play: "Play", openLarge: "Show it large", list: "Attached pictures",
} as const;
