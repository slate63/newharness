import type { Params, Project } from "@newharness/protocol";
import { attempt, call } from "./calls.ts";
import { onLeft, onPushed } from "./session.ts";
import { createStore, useStore } from "./store.ts";

export const projects = createStore<{ list: Project[] | null }>({ list: null });
onLeft(() => projects.set({ list: null }));

export const loadProjects = async (): Promise<void> => projects.set({ list: await call("projects.list", {}) });
onPushed((event) => {
  if (event.type === "projects.changed") void attempt(loadProjects);
});

export function putProject(project: Project): void {
  projects.set(({ list }) => {
    const others = (list ?? []).filter((each) => each.id !== project.id);
    return { list: [...others, project].sort((a, b) => a.name.localeCompare(b.name)) };
  });
}
export const updateProject = async (change: Params<"projects.update">): Promise<void> => putProject(await call("projects.update", change));

export const useProject = (id: string | null | undefined): Project | null => useStore(projects, ({ list }) => list?.find((project) => project.id === id) ?? null);
