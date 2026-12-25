import { TestClient } from "../../../fixtures/client.ts";
import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = {
  // With sharing off every request would be refused, which proves nothing. And the share is for a third person alone, never for Bob.
  own: async (ada, made, server) => {
    await ada.confirmed("server.updateSettings", { sharing: "people" });
    const { code } = await ada.confirmed("users.invite", { role: "member" });
    const cleo = new TestClient(server.port);
    await cleo.signIn("invitation", { code, username: "cleo", password: cleo.password });
    await cleo.connect();
    const { user } = await cleo.call("server.info", {});
    made.share = (await ada.call("shares.create", { conversationId: made.conversation, audience: { to: "people", people: [user.id] }, follows: false, days: 30 })).id;
  },
  attacks: ({ conversation, item, share }) => ({
    "shares.preview": { conversationId: conversation, itemId: item }, "shares.create": { conversationId: conversation, audience: { to: "everyone" }, follows: false, days: 30 },
    "shares.open": { id: share }, "shares.frame": { id: share, index: 0, theme: "light", scripts: false }, "shares.update": { id: share, follows: true }, "shares.withdraw": { id: share }, "shares.copy": { id: share },
  }),
  ownOnly: ["people.list", "shares.list", "shares.withMe"],
};
