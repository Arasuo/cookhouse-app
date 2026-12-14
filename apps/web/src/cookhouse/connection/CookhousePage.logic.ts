import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { CookhouseCommand, EnvironmentId, ProjectId } from "@t3tools/contracts";

type Project = Pick<
  EnvironmentProject,
  "id" | "title" | "environmentId" | "archivedAt" | "isScratch"
>;

export function kitchenProjects(
  projects: readonly Project[],
  environmentId: EnvironmentId | null,
  labels: ReadonlyMap<EnvironmentId, string>,
) {
  return projects
    .filter((project) => !project.archivedAt && !project.isScratch)
    .map((project) => {
      const ref = scopeProjectRef(project.environmentId, project.id);
      const label = labels.get(project.environmentId);
      return {
        ref,
        // The view and its file operations use the active project's actual server id.
        id: project.environmentId === environmentId ? project.id : scopedProjectKey(ref),
        name: labels.size > 1 && label ? `${project.title} · ${label}` : project.title,
      };
    });
}

export function nextKitchenName(projects: readonly Project[], environmentId: EnvironmentId) {
  // T3 commits the name to the new repository's README. Keep the private idea out of it.
  const names = new Set(
    projects.filter((p) => p.environmentId === environmentId).map((p) => p.title),
  );
  let name = "cookhouse";
  for (let n = 2; names.has(name); n++) name = `cookhouse ${n}`;
  return name;
}

export function matchesKitchenTarget(
  command: CookhouseCommand,
  projectId: ProjectId | null,
  objectiveId: string | null,
) {
  if (command.action === "start" && command.projectId === "new") return true;
  return (
    command.projectId === projectId &&
    (!("objectiveId" in command) || command.objectiveId === objectiveId)
  );
}
