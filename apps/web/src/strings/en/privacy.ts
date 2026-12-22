export const privacy = {
  log: "Connection log", logHelp: "Every connection the server made to another machine, or refused to make. You see your own; the administrator sees everyone's.", empty: "The server has not contacted any other machine for you.",
  when: "When", who: "Who", purpose: "What for", purposes: { connector: "MCP server" } as Record<string, string>, where: "Where", result: "Result", allowed: "Allowed", refused: "Refused", sent: "Sent", received: "Received", noTelemetry: "NewHarness sends no usage data to anyone.",
} as const;
