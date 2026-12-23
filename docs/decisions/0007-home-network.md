# 0007: Open to the home network without a certificate

The spec allowed plain HTTP only at `localhost`. A person who starts the server on a NAS then cannot reach it, not even to set it up, without a tunnel or a certificate. The owner decided that a new server must simply open at the machine's address, as other home server programs do.

So without `NH_PUBLIC_URL`, a certificate, a proxy or a second panel address, the server answers over plain HTTP to private addresses and to names that only a home network has. The port is whatever the person published in Docker.

**What still holds.** Names and addresses that are public are refused, which stops DNS rebinding. Every change must come from the server's own page, compared with the address and port the browser used. The setup code is still needed, and wrong passwords still slow down. With `NH_PUBLIC_URL` set, https is required as before.

**What is given up.** Passwords and conversations cross the home network unencrypted. The session cookie is not marked Secure at such an address, because browsers would drop it; it stays HTTP-only and same-site. The log, the README and the administration guide say this, and say not to forward the port from the internet.

**Checked by** `packages/nethelper/src/nethelper.test.ts`, `tests/unit/server/server.test.ts`, `tests/e2e/home-network.spec.ts`, `tests/browser-proofs/frame.spec.ts` and `tests/container/readme-commands.sh`.
