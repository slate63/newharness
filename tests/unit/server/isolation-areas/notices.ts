import type { IsolationArea } from "./index.ts";

export const area: IsolationArea = {
  own: async (ada, made) => {
    await ada.confirmed("notices.setServer", { push: false, hosts: [{ host: "zanzibar.example", home: false }] });
    made.noticeDevice = (await ada.confirmed("notices.addDevice", { kind: "webhook", name: "Zanzibar", url: "https://zanzibar.example/hook" })).device.id;
  },
  attacks: ({ conversation, noticeDevice: id }) => ({
    "presence.set": { looking: true, conversationId: conversation },
    "notices.updateDevice": { id, text: "text" }, "notices.removeDevice": { id }, "notices.test": { id },
    // Administration, refused to a member whatever the parameters.
    "notices.server": {}, "notices.setServer": { push: true, hosts: [] },
  }),
  // What the list tells of others is tried where the devices are tested.
  ownOnly: ["notices.devices", "notices.addDevice"],
};
