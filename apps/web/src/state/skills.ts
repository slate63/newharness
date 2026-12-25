import type { Params, Skill, SkillScan } from "@newharness/protocol";
import { useEffect } from "react";
import { uploadSkill } from "../protocol-client.ts";
import { zipFolder } from "../skills/files.ts";
import { strings } from "../strings.ts";
import { attempt, call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { useFeature } from "./server-info.ts";
import { createStore, useStore } from "./store.ts";
import { showToast } from "./toasts.ts";

/**
 * Installed skills, those a project adds, and the one check waiting for the user's yes or no.
 * A project's list is complete: its own skills first, then the user's and the bundled ones, with shadowing worked out for it.
 */
type SkillsState = { list: Skill[] | null; byProject: Record<string, Skill[]>; scan: (SkillScan & { projectId: string | null }) | null };
const empty: SkillsState = { list: null, byProject: {}, scan: null };
export const skills = createStore<SkillsState>(empty);
onLeft(() => skills.set(empty));

export async function loadSkills(): Promise<void> {
  const known = Object.keys(skills.get().byProject);
  const [list, ...perProject] = await Promise.all([call("skills.list", {}), ...known.map((projectId) => call("skills.list", { projectId }))]);
  skills.set((state) => ({ ...state, list, byProject: { ...state.byProject, ...Object.fromEntries(known.map((id, index) => [id, perProject[index] ?? []])) } }));
}

/** The skills usable in a project, or everywhere when there is none. Null until they have arrived. */
export function useSkillList(projectId: string | null): Skill[] | null {
  const found = useStore(skills, (state) => (projectId === null ? state.list : (state.byProject[projectId] ?? null)));
  const offered = useFeature("skills");
  const missing = offered && projectId !== null && found === null;
  useEffect(() => {
    if (missing) void attempt(async () => { const list = await call("skills.list", { projectId }); skills.set((state) => ({ ...state, byProject: { ...state.byProject, [projectId]: list } })); });
  }, [missing, projectId]);
  return found;
}
onPushed((event) => {
  if (event.type === "skills.changed") void attempt(loadSkills);
});

/** Shows what a skill contains before it is installed. A check that was still open is thrown away. */
function review(scan: SkillScan, projectId: string | null): void {
  discardScan();
  skills.set((state) => ({ ...state, scan: { ...scan, projectId } }));
}

export function discardScan(): void {
  const { scan } = skills.get();
  if (!scan) return;
  skills.set((state) => ({ ...state, scan: null }));
  // The server also clears what was never installed, so a failure here needs no message.
  call("skills.discard", { stagingId: scan.stagingId }).catch(() => undefined);
}

export const reviewFile = (file: File, projectId: string | null): Promise<boolean | undefined> => attempt(async () => { review(await uploadSkill(file), projectId); return true; });
export const reviewTemplate = (name: string, description: string, projectId: string | null): Promise<boolean | undefined> => attempt(async () => { review(await call("skills.create", { name, description }), projectId); return true; });
export const reviewDraft = (conversationId: string, path: string): Promise<boolean | undefined> => attempt(async () => { review(await call("skills.stageDraft", { conversationId, path }), null); return true; });

/** Shows a skill from a repository. The caller says what went wrong. */
export async function reviewFetched(wanted: Params<"skillSources.stage">, projectId: string | null): Promise<void> { review(await call("skillSources.stage", wanted), projectId); }

const largest = 50 * 1024 * 1024;
export async function reviewFolder(files: File[], projectId: string | null): Promise<void> {
  if (files.length === 0) return;
  if (!files.some((file) => /(^|\/)SKILL\.md$/i.test(file.webkitRelativePath || file.name))) return showToast("error", strings.skills.noManifest);
  if (files.length > 2000 || files.reduce((sum, file) => sum + file.size, 0) > largest) return showToast("error", strings.skills.tooLarge);
  await attempt(async () => review(await uploadSkill(await zipFolder(files)), projectId));
}

export async function installScan(scan: NonNullable<SkillsState["scan"]>): Promise<void> {
  const installed = await call("skills.install", { stagingId: scan.stagingId, ...(scan.projectId !== null && { projectId: scan.projectId }) });
  skills.set((state) => ({ ...state, scan: null }));
  await loadSkills();
  showToast("info", strings.skills.installed(installed.name));
}

export async function updateSkill(id: string, change: { enabled?: boolean; pinned?: boolean; loadConsent?: boolean }): Promise<void> {
  const { enabled, pinned, loadConsent } = await call("skills.update", { id, ...change });
  // Whether a skill is hidden by another depends on the project, so only what was changed is taken over.
  const apply = (list: Skill[]): Skill[] => list.map((skill) => (skill.id === id ? { ...skill, enabled, pinned, loadConsent } : skill));
  skills.set((state) => ({ ...state, list: state.list && apply(state.list), byProject: Object.fromEntries(Object.entries(state.byProject).map(([projectId, list]) => [projectId, apply(list)])) }));
}
