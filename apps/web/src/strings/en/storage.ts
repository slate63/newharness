export const storage = {
  yours: "Your data", yoursHelp: "Conversations, projects, memories, skills, workspaces and settings are kept on this server, in a folder of your own.", movedHelp: "See what is stored, export it, or delete everything.", used: (size: string, most: string) => `It takes ${size} of the ${most} you may use.`,
  disk: "Encryption of the disk", diskText: "What is stored is protected by the encryption of the disk under it, if there is any. The server cannot check whether the disk is encrypted. Saved keys and passwords are encrypted by the server, with a key that lies on the same disk.",
  backup: "Backup", backupStop: "Stop the server:", backupCopy: "Copy the volumes data, database and workspaces, or your own folders and database.", backupStart: "Start it again:", backupKeys: "The copy contains the server's keys, so whoever has it can read everything. Protect it as you protect the server.",
} as const;
