export const address = {
  phone: {
    title: { phone: "On this phone", ipad: "On this iPad", tablet: "On this tablet" },
    installed: "You are using the installed app.",
    apple: "In Safari, tap Share, then Add to Home Screen. You sign in once more there, because the app on the home screen keeps its own data.",
    install: "Install", learns: "Google, or the maker of another browser, learns the name, the icons and the address of this server when Android installs it.",
    noOffer: "This browser has not offered to install NewHarness. Chrome does so after about half a minute of use, and a button appears here. It does not if NewHarness is installed already, or if it does not trust the server's certificate.",
    done: "NewHarness is installed. Open it from the home screen.",
    onlySafe: "Android installs only from a safe address, one that begins with https://. You can still put a shortcut on the home screen: open the browser's menu and tap Add to Home screen.",
    guide: "The administration guide says how to give this server a safe address, under \"Reaching the server\".", ask: "Ask your administrator for a safe address.",
  },
} as const;
