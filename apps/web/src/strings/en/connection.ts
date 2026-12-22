export const connection = {
  connecting: "Connecting to the server", lost: "The connection to the server is lost. Your conversations are safe on the server, and this page catches up when the connection returns.",
  retryNow: "Try now", blocked: "Not available while the server cannot be reached.", back: "Connected to the server again.",
  offline: "Offline mode is on", offlineDetail: "The server connects to nothing but model programs on private addresses the administrator has listed.",
  network: "Using the network", networkDetail: "The server is carrying your traffic to another machine right now. The connection log in Privacy lists where.",
} as const;
