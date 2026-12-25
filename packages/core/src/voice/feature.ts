import type { FeatureModule } from "../feature.ts";
import { voiceRoute } from "./routes.ts";
import { Voice } from "./voice.ts";

export const voiceFeature: FeatureModule = {
  name: "voice",
  create: (services) => {
    const voice = new Voice(services);
    return {
      handlers: {
        "voice.status": { run: (_params, { user }) => voice.status(user.id) },
        "voice.test": { administrator: true, run: (_params, { user }) => voice.test(user.id, AbortSignal.timeout(120_000)) },
      },
      routes: [voiceRoute(services, voice)],
    };
  },
};
