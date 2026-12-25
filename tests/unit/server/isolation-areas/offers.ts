import { TestClient } from "../../../fixtures/client.ts";
import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = {
  // What Ada offers can be read by everybody, as she meant it. What nobody may see any more is offered by an account that is switched off.
  own: async (ada, made, server) => {
    await ada.confirmed("server.updateSettings", { sharing: "people" });
    const mine = await ada.call("helpers.save", { text: "---\nname: offered-by-ada\ndescription: For everybody here\n---\nLook." });
    made.offer = (await ada.call("offers.save", { kind: "helper", id: mine.id, forAll: false })).id;
    const { code } = await ada.confirmed("users.invite", { role: "member" });
    const dora = new TestClient(server.port);
    await dora.signIn("invitation", { code, username: "dora", password: dora.password });
    await dora.connect();
    const { id } = await dora.call("helpers.save", { text: "---\nname: zanzibar\ndescription: Knows zanzibar\n---\nLook for zanzibar." });
    made.endedOffer = (await dora.call("offers.save", { kind: "helper", id, forAll: false })).id;
    const { user } = await dora.call("server.info", {});
    await ada.confirmed("users.update", { id: user.id, disabled: true });
  },
  attacks: ({ helper, offer, endedOffer }) => ({
    "offers.save": { kind: "helper", id: helper, forAll: false }, "offers.withdraw": { id: offer }, "offers.read": { id: endedOffer }, "offers.add": { id: endedOffer, hash: "x" },
  }),
  ownOnly: ["offers.list"],
};
