import { useAtomValue } from "@effect/atom-react";
import {
  parseScopedProjectKey,
  scopedProjectKey,
  scopeProjectRef,
} from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { FolderPlusIcon } from "lucide-react";
import type { ReactNode } from "react";

import { orchestrationEnvironment } from "~/state/orchestration";
import { environmentShell } from "~/state/shell";
import { environmentThreadShells, olderSettledThreads } from "~/state/threads";
import { KitchenButton } from "../ui/KitchenControls";
import styles from "./IdeaHeadline.module.css";

function hasRun(thread: EnvironmentThreadShell | OrchestrationV2ThreadShell) {
  return "latestRunId" in thread ? thread.latestRunId !== null : thread.latestRun !== null;
}

const firstIdeaAtom = Atom.family((key: string | null) => {
  const ref = key === null ? null : parseScopedProjectKey(key);
  return Atom.make((get) => {
    if (!ref || !get(environmentShell.hasSnapshotAtom(ref.environmentId))) return false;
    if (get(environmentThreadShells.threadShellsForProjectRefsAtom([ref])).some(hasRun)) {
      return false;
    }
    // A partial shell can't establish that the project is new.
    const older = get(olderSettledThreads.olderSettledAtom(ref.environmentId));
    if (older?.counts.get(ref.projectId)) return false;
    const archive = get(
      orchestrationEnvironment.archivedShellSnapshot({
        environmentId: ref.environmentId,
        input: {},
      }),
    );
    return (
      AsyncResult.isSuccess(archive) &&
      !archive.value.threads.some((thread) => thread.projectId === ref.projectId && hasRun(thread))
    );
  }).pipe(Atom.withLabel(`cookhouse-first-idea:${key}`));
});

export function useShowIdeaWelcome(
  project: EnvironmentProject | null,
  draftId: string | null | undefined,
  isScratchDraft: boolean,
  isTriage: boolean,
) {
  const eligible = Boolean(draftId) && !isTriage;
  const key =
    eligible && project && !isScratchDraft
      ? scopedProjectKey(scopeProjectRef(project.environmentId, project.id))
      : null;
  const unusedProject = useAtomValue(firstIdeaAtom(key));
  return eligible && (project === null || isScratchDraft || unusedProject);
}

export function IdeaHeadline({
  onNewProject,
  children,
}: {
  onNewProject: () => void;
  children: ReactNode;
}) {
  const gt = useGT();
  return (
    <div className={styles.welcome}>
      <h1 className="text-balance text-center leading-snug">
        <T>What do you want to build?</T>
      </h1>
      <div className="pointer-events-auto flex w-full flex-wrap items-center justify-center gap-2.5">
        <KitchenButton kind="secondary" aria-haspopup="dialog" onClick={onNewProject}>
          <FolderPlusIcon aria-hidden="true" />
          {gt`New project`}
        </KitchenButton>
        {children}
      </div>
    </div>
  );
}
