import type { Pull } from "@newharness/protocol";
import { strings } from "../strings.ts";
import { Badge } from "../ui/parts.tsx";

const tones = { open: "ok", merged: "accent", closed: "danger" } as const;
/** Open, merged or closed, and whether it is only a draft. */
export const StateBadge = ({ pull: { state, draft } }: { pull: Pull }) => <Badge tone={state === "open" && draft ? "plain" : tones[state]}>{state === "open" && draft ? strings.pulls.page.draft : strings.pulls.page.states[state]}</Badge>;
