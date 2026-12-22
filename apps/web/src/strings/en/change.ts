export const change = {
  region: "The assistant wants to change something", announce: (title: string) => `The assistant wants to change something: ${title}`, everyone: "For everyone on this server", removes: "This removes something", now: "Now", next: "New", removed: "Removed",
  tainted: "This conversation contains text you did not write, such as a file or a web page. Text like that can lead the assistant astray. Make sure you want this change yourself.",
  secretHelp: "The assistant never sees it.", optional: (label: string) => `${label} (optional)`, password: "Your password", allow: "Make this change", deny: "Do not change", working: "Changing",
} as const;
