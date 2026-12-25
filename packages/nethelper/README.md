# The network helper

The only process that listens for connections and the only one that opens them. Everything else asks it.

**Entry points**

- `src/main.ts` is the program, for a server and for a runner.
- `src/ingress.ts` and `src/home-ingress.ts` take requests from browsers and pass them to the core.
- `src/egress.ts` is the proxy for connections to the outside. `src/policy.ts` decides about each one, and `src/addresses.ts` knows which addresses are private.
- `src/control.ts` takes the policy from the core and sends back the record of connections.
- `src/holder-link.ts` connects a runner to its server.
- `src/index.ts` exports the client side, which the core uses.

**What it may not do**

- Connect to a host that the policy does not name, or look its name up.
- Reach anything before the core has sent a policy.
- Connect without a record.
- Know what is in a conversation. It has no database and no files of people.

Its only dependency is `ws`. Please keep it small: it is the part that strangers can reach.

More: [Security model](../../docs/development/security-model.md#the-network-helper).
