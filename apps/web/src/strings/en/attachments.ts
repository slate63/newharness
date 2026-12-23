export const attachments = {
  add: "Attach files", unavailable: "Attachments are not part of this server yet.", drop: "Drop files to attach them", remove: (name: string) => `Remove ${name}`, uploading: "Uploading", progress: (percent: number) => `Uploading, ${percent}%`,
  later: "Fetched when the chat starts", fetching: "Fetching", makePrivate: "Private", privateHelp: "Nothing from this conversation is remembered.", privateLabel: (name: string) => `Keep ${name} private`,
  failed: (name: string, why: string) => `${name} was not attached. ${why}`, tooMany: "A message can carry up to 20 files. Remove some first.", list: "Attached files",
  delivery: { text: "Read as text", image: "Shown to the model", stored: "Stored; the model reads parts of it", unreadable: "The model cannot read it" }, refused: "Not seen by the model", private: "Private",
  shared: {
    here: "What you shared is in this new chat. Nothing is sent until you send it.", tooMuch: "That is too much to share at once: at most 20 files and 100 MB.",
    signIn: "Sign in to go on with what you shared.", nobody: "Nobody was signed in here, so what you shared was not kept. Sign in, then share it again.", gone: "What you shared is not here any more. Share it again.",
  },
  takePhoto: "Take a photo", chooseFile: "Choose a file", photoComing: "Getting the photo ready", keepsPlace: "This photo still holds the place it was taken.",
} as const;
