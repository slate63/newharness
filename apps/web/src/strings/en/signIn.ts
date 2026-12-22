export const signIn = {
  title: "Sign in", username: "Username", password: "Password", code: "Code from your authenticator app", submit: "Sign in",
  codeNeeded: "Enter the six-digit code from your authenticator app.",
  honest: "Whoever runs this server can read what is stored on it, including your conversations.",
  haveInvitation: "I have an invitation code", haveReset: "I have a reset code", backToSignIn: "Back to sign in",
  forgot: "Forgotten your password? Ask the administrator for a reset code. There is no email.",
  wait: (time: string) => `Too many attempts. You can try again in ${time}.`,
  unreachableTitle: "The server is not answering",
  unreachable: "This page cannot reach its server. Check that the server is running and that you are on the right network.",
  outdatedTitle: "This page is out of date", outdated: "The server has been updated since this page was opened. Reload the page to get the matching version.",
  ended: "You have been signed out. Sign in again to carry on.",
} as const;
