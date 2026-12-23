export const pulls = {
  hosts: "Git hosts", lead: "Save a token once, and it is used for every repository of that host: to clone, fetch, pull and push.",
  none: "No git host is saved yet. Public repositories can be cloned without one.",
  add: "Add a git host", edit: "Change", editLabel: (address: string) => `Change ${address}`, editTitle: "Change a git host", test: "Test", testing: "Asking the host", testLabel: (address: string) => `Test ${address}`, worked: "The host accepts the token.",
  removeLabel: (address: string) => `Remove ${address}`, removeTitle: (address: string) => `Remove ${address}?`, removeText: "The token is deleted from this server. It still works at the git host until you end it there. Workspaces stay, but private repositories need another sign-in.", removed: (address: string) => `${address} was removed.`,
  kinds: { github: "GitHub", gitlab: "GitLab", forgejo: "Forgejo", gitea: "Gitea" }, as: (name: string) => `Signed in as ${name}`,
  may: (rights: string) => `May: ${rights}`, notKnown: "What the token may do is not known until it is used.", missing: (rights: string) => `The token lacks: ${rights}`, ends: (when: string) => `Ends ${when}`, ended: (when: string) => `Ended ${when}`,
  address: "Address of the host", addressHelp: "Only the host itself, such as https://github.com. It must be on the administrator's list.", token: "Access token", tokenHelp: "Make one in the settings of your account at the git host. It is kept encrypted on this server and sent only to this address. The assistant and its commands never see it.",
  tokenKept: "Leave empty to keep the saved token.", tokenMoved: "Enter the token for the new address. The saved one is deleted.", plain: "This address has no https, so the token travels where others in the network can read it. Use it only at home.",
  save: "Save", saving: "Asking the host", needed: "What the token needs",
  rights: [
    ["GitHub, fine-grained", "Contents: write. Pull requests: write. Commit statuses: read. Actions: read. Issues: write, to comment on a whole pull request. Workflows: write, only to change workflow files."],
    ["GitHub, classic", "repo. Also workflow, only to change workflow files."],
    ["GitLab", "api"],
    ["Forgejo and Gitea", "repository: write. issue: write. user: read."],
  ],
  cloneHelp: "Not needed for a host you saved in the settings under Git hosts.",
} as const;
