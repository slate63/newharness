import { UserError } from "../errors.ts";

/** What can stand in a header, or be sent as a key: printable ASCII. */
export const isHeaderValue = (value: string): boolean => /^[\x20-\x7e]*$/.test(value);
/** Headers that belong to the request itself or to the browser's session. */
const ownHeaders = /^(host|content-length|content-type|connection|transfer-encoding|upgrade|te|trailer|expect|keep-alive|cookie|proxy-.*|x-nh-.*)$/i;

/** Refuses a header that a person may not add to requests of the server. The value is not repeated in the message: it may be shown or logged. */
export function checkHeader(name: string, value: string): void {
  if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name) || !isHeaderValue(value)) throw new UserError("invalid", `"${name}" is not a usable header.`);
  if (ownHeaders.test(name)) throw new UserError("invalid", `The header ${name} is set by the server itself.`);
}
