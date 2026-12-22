import type { ErrorCode } from "@newharness/protocol";

/** A failure meant for the person: the message says what happened and what to do. */
export class UserError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) { super(message); this.code = code; }
}
/** The database cannot be reached for now. Said plainly, because no part of the server works without it. */
export const databaseAway = "The server cannot reach its database. Try again in a moment. If this goes on, tell the administrator.";
/** What a person is told about a failure of the database, if it is one that passes. */
export const databaseProblem = (code: string): string | undefined =>
  code === "unreachable" ? databaseAway : code === "55P03" ? "The database is busy, perhaps with a backup. Try again later." : undefined;
export const notFound = (what: string): UserError => new UserError("not-found", `That ${what} no longer exists.`);
