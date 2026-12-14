import { workspaceAreaProps } from "../lib/workspaceFocus";
import { useGT } from "gt-react";
import { MessageSquareDashedIcon } from "lucide-react";

import { openCommandPalette } from "../commandPaletteBus";
import { isElectron } from "../env";
import { useScratchProject } from "../hooks/useScratchProject";
import { usePrimaryEnvironmentId } from "../state/environments";
import { KitchenButton } from "../cookhouse/ui/KitchenControls";
import { IdeaHeadline } from "../cookhouse/chat/IdeaHeadline";
import { KitchenWelcome } from "../cookhouse/chat/KitchenWelcome";
import styles from "../cookhouse/chat/KitchenWelcome.module.css";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

export function NoProjectsHero() {
  const gt = useGT();
  const contentArea = workspaceAreaProps("home", 1, gt`Home`);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { scratchEnvironmentId, startScratchThread } = useScratchProject();
  const scratchTargetEnvironmentId = scratchEnvironmentId(primaryEnvironmentId);

  const addProject = () => openCommandPalette({ open: "add-project" });
  const startIdea =
    scratchTargetEnvironmentId === null
      ? null
      : () => void startScratchThread(scratchTargetEnvironmentId);
  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        {/* The desktop window only moves where CSS opts in, so keep a titlebar strip. */}
        {isElectron ? <WorkspacePageHeader electron /> : null}
        <div className={styles.welcome}>
          <div className={styles.empty}>
            <KitchenWelcome onSelect={startIdea ?? addProject} />
            <IdeaHeadline onNewProject={addProject}>
              {startIdea === null ? null : (
                <KitchenButton kind="primary" onClick={startIdea}>
                  <MessageSquareDashedIcon aria-hidden="true" />
                  {gt`No project`}
                </KitchenButton>
              )}
            </IdeaHeadline>
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}
