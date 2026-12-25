export const voice = {
  /** What is said in place of what cannot be read aloud. */
  code: (lines: number) => (lines === 1 ? "Code, 1 line." : `Code, ${lines} lines.`), table: (rows: number) => (rows === 1 ? "Table with 1 row." : `Table with ${rows} rows.`),
  /** These three also stand inside a sentence. Alone they get the full stop of `sentence`. */
  link: "Link", formula: "Formula", picture: "Picture", sentence: (words: string) => `${words}.`,

  read: "Read aloud", reading: "Reading aloud", back: "Back", pause: "Pause", goOn: "Go on", next: "Next", stop: "Stop", stopReading: "Stop reading", speed: "Speed", times: (speed: number) => `${speed}×`,
  noVoice: (language: string) => `This device has no voice for ${language}. Add one in its settings.`,
  silent: "This browser does not start to speak. Tap Read aloud once more.", stopped: "This browser stopped speaking. Tap Read aloud once more.",
  goOnHere: "Read with this device's voice", serverStopped: (reason: string) => `The voice stopped: ${reason}`, unplayable: "this browser cannot play what the speech program sent.",

  dictate: "Dictate", stopListening: "Stop listening", starting: "Waiting for the microphone", listening: "Listening", writing: "Writing down what you said",
  unsafeAddress: "The browser gives the microphone only to a safe address. Your keyboard's own microphone key may work here.",
  looking: "Looking for a model for speech.", noDevice: "This browser cannot recognise this language on the device itself. Choose another way under Settings, General.",
  noListenerAdministrator: "Choose a model for listening under Settings, Models. LM Studio has none. Ollama or whisper.cpp do, as a second connection.", noListener: "Your administrator has not chosen a model for listening.",
  microphoneBlocked: "The browser blocks the microphone for this address. Allow it in the browser's settings.", noMicrophone: "This device has no microphone.", microphoneFailed: "The microphone stopped. Try again.",
  tooSlow: "The speech program cannot keep up. What you said so far is being written.", quiet: "Nobody spoke for a minute, so the microphone is off.", longest: "The microphone is off after 30 minutes. Press it again to go on.",
  keptSoFar: (reason: string) => `${/[.!?]$/.test(reason) ? reason : `${reason}.`} Your text so far is kept.`,
  /** Stands in the message where something was said. */
  mark: (number: number) => `[not understood ${number}]`, failed: (count: number) => (count === 1 ? "One part was not understood." : `${count} parts were not understood.`), tryAgain: "Try again",

  settings: "Speaking and listening", settingsHelp: "For \"Read aloud\" under a reply, for the microphone in the message box, and for talking.",
  readWith: "Read aloud with", device: "The voices of this device", server: "The server's voice", deviceHelp: "The text does not leave this device. Voices that send it to their maker are left out.",
  serverHelp: (machine: string) => `The text goes to ${machine}, which makes the sound. This server keeps none of it.`, serverGone: "The server has no model for speaking at the moment.",
  voice: "Voice", voiceHelp: "Used for replies in its language. Another language gets a voice of its own.", anyVoice: "Chosen by this device", voiceAway: "Your voice from another device", firstVoice: "The first one",
  serverVoiceHelp: "The speech program does not name its voices. Its own description does. Leave this empty for its usual one.", speedHelp: "Holds on every device.",
  cannot: "This browser cannot read aloud with a voice of its own.",
  dictateWith: "Dictate with", dictateServer: "The server's model", dictateDevice: "Recognition on this device", dictateOff: "Nothing, hide the microphone",
  hears: (machine: string) => `What you say goes to ${machine} and is turned into text there. This server keeps none of it.`, hearsHere: "What you say is turned into text on this device and does not leave it.",
  toAddress: "Set up a safe address", toModels: "Choose a model",
  turnPause: "End of what you say", turnPauseHelp: "For talking. After this much quiet, what you said is sent.", seconds: (seconds: number) => (seconds === 1 ? "1 second" : `${seconds} seconds`),
  interrupt: "Talk over the voice", interruptHelp: "For talking. When you speak while the assistant does, it stops and listens. Works best with headphones.",
  language: "Language", languageHelp: "The one you speak, and the one replies are read in.", anyLanguage: "Recognised each time",

  talk: {
    talk: "Talk", talkHint: "Talk with the assistant without using your hands", end: "End",
    listening: "Listening", thinking: "Thinking", speaking: "Speaking", paused: "Paused. Tap to go on.",
    tapThinking: "Tap to say something else", tapSpeaking: "Tap to stop it and speak", speakOver: "Speak, or tap, to stop it",
    /** Why it cannot be used here. */
    needsServer: "Talking needs the server's model for listening. You chose recognition on this device under Settings, General.",
    noServerVoice: "The server has no model for speaking. Choose the voices of this device under Settings, General.", noDeviceVoice: "This browser has no voice of its own. Choose the server's voice under Settings, General, if there is one.",
    /** Why it stopped. */
    hearNothing: "I hear nothing. Tap to go on.", notUnderstood: "I could not understand that. Say it again, or type it.", because: (words: string, reason: string) => (reason ? `${words} (${reason})` : words),
    connectionLost: "The connection is lost. Tap to go on when it is back.", takesLong: "The model takes long. The answer will be in the chat.", needDecision: "I need your decision on the screen.",
    voiceStopped: "The voice stopped. Tap to go on.", replyFailed: "The answer broke off. Tap to ask again.",
  },
} as const;
