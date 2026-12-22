export const account = {
  password: "Password", passwordHelp: "Changing it signs you out everywhere else and ends your API keys.", newPassword: "New password", changePassword: "Change password", passwordChanged: "Your password is changed.",
  second: "Second factor", secondOff: "Off. A code from an authenticator app, asked for along with your password, keeps others out even if they learn it.", secondOn: "On. Signing in needs a code from your authenticator app.",
  start: "Set up a second factor", beginSecond: "Begin", removeSecond: "Remove the second factor", removeSecondText: "Signing in will need only your password.", secret: "Secret key", uri: "Setup address", secretHelp: "Add this key to your authenticator app by hand, or open the setup address on a device that has one. Then enter the code it shows.",
  code: "Six-digit code", finish: "Turn it on", secondEnabled: "The second factor is on.", secondRemoved: "The second factor is off.",
  sessions: "Where you are signed in", current: "This session", revoke: "Sign out", revokeLabel: (browser: string) => `Sign out ${browser}`, lastUsed: (time: string) => `Last used ${time}`, expires: (time: string) => `Expires ${time}`, from: (address: string) => `From ${address}`,
  export: "Export", exportHelp: "Everything the server stores for you, in one file.", exportAction: "Export everything", exportStarted: "The export is on its way to your downloads.",
  delete: "Delete everything", deleteHelp: "Deletes every conversation, project, memory, workspace, file and setting you have here. The audit log and the connection log are kept: your username, when and from which address you signed in, and which hosts were contacted for you. They never held what you wrote. This cannot be undone.", deleteAction: "Delete everything", deleteTitle: "Delete all your data?",
  deleteConfirm: (name: string) => `Type your username, ${name}, to confirm.`, deleteMismatch: "That is not your username.",
} as const;
