/** Why a mail, calendar, contact or file server could not be used. The message is written for a person and never holds a password. */
export class AccountError extends Error {
  readonly code:
    /** The server did not take the user name and password. */
    | "password"
    /** It showed a certificate that nobody vouches for, or another one than the agreed one. Nothing was sent. */
    | "certificate"
    /** It would not encrypt the connection. The password was not sent. */
    | "encryption"
    /** It sent, or was to be sent, more than is allowed. */
    | "limit"
    /** The server said no, or the address is not one that was agreed to. */
    | "refused"
    /** The mail or file is not there. */
    | "gone"
    /** What was asked for cannot be sent as it is. */
    | "invalid"
    | "unreachable";
  /** With `certificate`, the SHA-256 of the one that was shown, when an agreed one was expected. */
  readonly offered: string | undefined;
  constructor(code: AccountError["code"], message: string, offered?: string) {
    super(message);
    this.code = code;
    this.offered = offered;
  }
}

const untrusted = /^(ERR_TLS_CERT_\w+|\w*SELF_SIGNED_CERT\w*|UNABLE_TO_(GET_ISSUER|VERIFY)\w*|CERT_\w+|HOSTNAME_MISMATCH)$/;

/** What went wrong, in words of our own. Libraries put commands into their errors, and a command can hold a password, so nothing of theirs is kept but the message. */
export function accountError(error: unknown, host: string): AccountError {
  for (let each = error, depth = 0; each instanceof Error && depth < 5; each = each.cause, depth++) {
    if (each instanceof AccountError) return each;
    if (untrusted.test(String((each as { code?: unknown }).code))) return new AccountError("certificate", `Nobody this server trusts vouches for the certificate of ${host}.`);
  }
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  return new AccountError("unreachable", `${host} could not be reached: ${said(cause instanceof Error ? cause.message : String(cause))}`);
}

/** Text of a server as one short line. */
export const said = (text: string): string => oneLine(text).slice(0, 300);

// Every character that some program takes for the end of a line, and the other control characters.
const control = /[\p{Cc}\u2028\u2029]+/gu;
export const oneLine = (text: string): string => text.replace(control, " ").trim();

/** Refuses what would begin another line, and with it another header field or command. */
export function noLineBreak(what: string, ...texts: (string | undefined)[]): void {
  if (texts.some((text) => text !== undefined && /[\r\n\0\v\f\u0085\u2028\u2029]/.test(text))) throw new AccountError("invalid", `${what} cannot contain a line break.`);
}
