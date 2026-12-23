export const voice = {
  /** What is said in place of what cannot be read aloud. */
  code: (lines: number) => (lines === 1 ? "Code, 1 line." : `Code, ${lines} lines.`), table: (rows: number) => (rows === 1 ? "Table with 1 row." : `Table with ${rows} rows.`),
  /** These three also stand inside a sentence. Alone they get the full stop of `sentence`. */
  link: "Link", formula: "Formula", picture: "Picture", sentence: (words: string) => `${words}.`,

  read: "Read aloud", reading: "Reading aloud", back: "Back", pause: "Pause", goOn: "Go on", next: "Next", stop: "Stop", stopReading: "Stop reading", speed: "Speed", times: (speed: number) => `${speed}×`,
  noVoice: (language: string) => `This device has no voice for ${language}. Add one in its settings.`,
  silent: "This browser does not start to speak. Tap Read aloud once more.", stopped: "This browser stopped speaking. Tap Read aloud once more.",
  settings: "Speaking and listening", settingsHelp: "For \"Read aloud\" under a reply. The voices are those of this device, so the text does not leave it. Voices that send it to their maker are left out.",
  voice: "Voice", voiceHelp: "Used for replies in its language. Another language gets a voice of its own.", anyVoice: "Chosen by this device", voiceAway: "Your voice from another device", speedHelp: "Holds on every device.",
  cannot: "This browser cannot read aloud.",
} as const;
