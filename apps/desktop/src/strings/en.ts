export const strings = {
  app: "NewHarness", view: "View",
  noServer: "This app does not know your server yet.", noServerHelp: "Start it once with the address of your server, such as --server=http://192.0.2.10:8080", badServer: (given: string) => `This is not the address of a server: ${given}`,
  outside: "Open this address in your browser?", open: "Open", cancel: "Cancel",
  panel: "Let this window reach a second address?", panelHelp: (address: string) => `${address}\n\nYour server says that it shows the side panel there. Allow it only if you or your administrator set up such an address. The app then starts again.`, allow: "Allow", refuse: "Don't allow",
  sentAway: (host: string) => `${host} led to another address, which this window does not open.`,
  away: (host: string) => `Cannot reach ${host}.`, awayMac: "If you refused access to your network, allow it in System Settings, Privacy & Security, Local Network.", again: "Try again", quit: "Quit",
  leave: "Leave without saving?", leaveHelp: "What you changed on this page is not saved yet.", stay: "Stay", leaveNow: "Leave",
} as const;
