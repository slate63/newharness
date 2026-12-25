export const privacy = {
  log: "Connection log", logHelp: "Every connection the server made to another machine, or refused to make. You see your own; the administrator sees everyone's.", empty: "The server has not contacted any other machine for you.",
  when: "When", who: "Who", purpose: "What for", purposes: {
    model: "model", connector: "MCP server", git: "git", sandbox: "sandbox", package: "package", update: "update", search: "web search", web: "web page", certificate: "certificate", notify: "notification", hook: "hook", plugin: "skill or plugin", feed: "feed", server: "paired server", browser: "browser window", registry: "MCP registry",
  } as Record<string, string>, where: "Where", result: "Result", allowed: "Allowed", refused: "Refused", sent: "Sent", received: "Received", noTelemetry: "NewHarness sends no usage data to anyone.",
} as const;
