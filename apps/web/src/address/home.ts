/** The private address in the address of a page, or null when it has a name, is public, or is the machine itself. The server looks at it again. */
export function homeAt(url: string): string | null {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  return /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)[\d.]+$/.test(host) || /^f[cd][0-9a-f]{2}:/.test(host) ? host : null;
}
