import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = {
  own: async () => {},
  // Administration, refused to a member whatever the parameters.
  attacks: () => ({
    "address.status": {}, "address.propose": { way: "front", url: "https://nas.example.ts.net" }, "address.startCheck": {}, "address.use": { trustProxy: false },
    "address.setHome": { home: "192.168.1.20" }, "address.renew": {}, "address.remove": {}, "address.setPlain": { allowed: true },
  }),
  ownOnly: [],
};
