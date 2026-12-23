export const attachments = {
  add: "Attach files", unavailable: "Attachments are not part of this server yet.", drop: "Drop files to attach them", remove: (name: string) => `Remove ${name}`, uploading: "Uploading", progress: (percent: number) => `Uploading, ${percent}%`,
  later: "Fetched when the chat starts", fetching: "Fetching", makePrivate: "Private", privateHelp: "Nothing from this conversation is remembered.", privateLabel: (name: string) => `Keep ${name} private`,
  failed: (name: string, why: string) => `${name} was not attached. ${why}`, tooMany: "A message can carry up to 20 files. Remove some first.", list: "Attached files",
  delivery: { text: "Read as text", image: "Shown to the model", stored: "Stored; the model reads parts of it", unreadable: "The model cannot read it" }, refused: "Not seen by the model", private: "Private",
  takePhoto: "Take a photo", chooseFile: "Choose a file", photoComing: "Getting the photo ready", keepsPlace: "This photo still holds the place it was taken.",
} as const;
