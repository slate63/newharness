/** Run inside the container when the administrator's password is lost. Prints a one-time reset code. */
import { dropSecondFactor, issueResetCode } from "@newharness/core";
import { readConfig } from "./config.ts";

const username = process.argv[2];
const alsoFactor = process.argv.includes("--remove-second-factor");
if (!username) {
  console.error("Usage: node apps/server/src/reset-password.ts <username> [--remove-second-factor]");
  process.exit(2);
}
const read = readConfig(process.env);
if (!read.ok) {
  console.error(read.reason);
  process.exit(78);
}
const { dataDir, database } = read.config.core;
const code = issueResetCode(dataDir, database, username);
if (!code) {
  console.error(`There is no account named ${username}.`);
  process.exit(1);
}
if (alsoFactor && dropSecondFactor(dataDir, database, username)) console.log("The second factor was removed, and every session was ended.");
console.log(`Reset code: ${code}   Open the sign-in page, choose "I have a reset code", and use it within 24 hours.`);
