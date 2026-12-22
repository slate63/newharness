export const web = {
  title: "The web", offline: "The server's offline mode is on, so none of this works now.",
  levels: { off: "Off", pages: "Open pages people name", search: "Search too" },
  levelHelp: { off: "The assistant has no access to the web.", pages: "No outside service. A site sees this server's address.", search: "Search words go to one service." },
  service: "Search service", services: { brave: "Brave Search", tavily: "Tavily", searxng: "SearXNG", wikipedia: "Wikipedia" },
  learns: {
    brave: "Search words and this server's address go to Brave, which says it keeps them for up to 90 days. Needs an account, a card and a key. $5 for 1,000 searches, with $5 free each month.",
    tavily: "Search words and this server's address go to Tavily, which may keep them and train its models with them. Works without an account up to a limit that Tavily does not publish. A free key gives 1,000 searches a month.",
    searxng: "A search server of your own, in a container beside this one. It passes the words on to the search engines it is set up with, and they see its address.",
    wikipedia: "Search words and this server's address go to Wikipedia. No account. Finds only articles of Wikipedia.",
  },
  key: "Key", keySaved: "saved, type to replace", keyHelp: "Kept encrypted on the server.", keyRemoved: "The saved key is removed when you save.",
  address: "Address", addressExample: "http://192.168.1.20:8888", allowPrivate: "Allow this private address",
  privateHelp: (host: string) => `${host} is a private address. The server reaches those only when they are listed. This adds it to the list.`,
  country: "Country", countryHelp: "Two letters, such as de. Empty for none.", language: "Language", languageHelp: "Such as en. Sites whose pages are opened see it too.",
  perMonth: "Searches each month, whole server", perDay: "Searches each day, one person", blocked: "Never open these sites", blockedHelp: "One per line, such as example.org. Everything below a site is blocked with it.",
  saveAndTest: "Save and test", test: "Test", testing: "Testing", used: (used: string, most: string) => `${used} of ${most} searches this month`,
  results: (count: number, seconds: string) => `${count === 1 ? "1 result" : `${count} results`} in ${seconds} s`,
  problems: {
    service: "Choose a service.", key: "Enter the key.", address: "Enter the address of your SearXNG server.", tick: "Tick \"Allow this private address\" first.", country: "Enter two letters, or nothing.", language: "Enter two or three letters.",
    number: (minimum: string, maximum: string) => `Enter a whole number from ${minimum} to ${maximum}.`, sites: "Enter at most 500 sites, each with at most 300 characters.",
  },
} as const;
