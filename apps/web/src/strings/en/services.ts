export const services = {
  goOn: "Continue", startAgain: "Start again", finish: "Finish", showAddress: "Show the full address of that page",
  steps: "Steps to sign in",
  openStep: (host: string) => `Open the sign-in page at ${host} and agree there. That page is not part of NewHarness.`,
  failsStep: 'Your browser then shows a page that cannot be opened, for example with "This site can\'t be reached".', expected: "That is expected.", failsStay: "Do not close it yet.",
  copyStep: (start: string) => ["On that page, copy the whole address from your browser's address bar. It starts with ", start, ", even if your browser shows it without http://. Come back here and paste it below. Do it right away, because it works only for a short time."] as const,
  addressStart: "http://localhost", field: "Address of that page", pasteFirst: "Paste the address first.",
  left: (time: string) => `${time} left`, over: "The time for this sign-in is over.",
  otherWay: "The service shows an error about the return address", otherWayHelp: "Press this only if the service's page says so. It starts the sign-in again in another way.",
  otherPaste: "Started again in another way: you now bring the address back yourself. Open the sign-in page again.", otherItself: "Started again in another way: the service now sends you back here by itself. Open the sign-in page again.",
  clientSecret: "Client secret", hasSecret: "The service also gave me a client secret", secretNeedsId: "Enter the client ID that the secret belongs to.",
} as const;
