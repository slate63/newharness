export const setup = {
  title: "Set up this server", intro: "No one has an account here yet. The first person to enter the setup code becomes the administrator.",
  code: "Setup code", codeHelp: "The code is in the server's container log. Print it with this command. If it has expired, reload this page and look at the log again.",
  command: 'docker compose logs server | grep "Setup code"', submit: "Create the administrator account",
} as const;
