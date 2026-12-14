import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandOutcomeUnknown,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { CookhouseArtifact, EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { lazy, Suspense, useState } from "react";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { KitchenScene } from "./art/KitchenScene";
import { prepareDownload, saveDownload } from "./download";
import type { CookhouseViewProps } from "./connection/CookhousePage";
import { KitchenWorkspace } from "./ui/KitchenWorkspace";

const ArtifactReader = lazy(() => import("./ArtifactReader"));

export function CookhouseView({ environmentId, ...props }: CookhouseViewProps) {
  const gt = useGT();
  const messages = useMessages();
  const [open, setOpen] = useState<{
    environmentId: EnvironmentId;
    file: CookhouseArtifact;
  } | null>(null);
  const publish = useAtomCommand(serverEnvironment.cookhouseExport, { reportFailure: false });
  const download = useAtomCommand(serverEnvironment.cookhouseDownload, { reportFailure: false });
  const catalog = useAtomCommand(serverEnvironment.cookhouseCatalog, { reportFailure: false });
  const canBrowse = useAtomValue(serverEnvironment.cookhouseCatalog.permissionAtom(environmentId));
  const canExport = useAtomValue(serverEnvironment.cookhouseExport.permissionAtom(environmentId));
  const snapshot = props.snapshot;
  const run = snapshot?.run;
  const file =
    open && open.environmentId === environmentId
      ? run?.artifacts.find((item) => item.id === open.file.id && item.digest === open.file.digest)
      : undefined;

  return (
    <>
      <KitchenWorkspace
        {...props}
        canExport={canExport}
        browseDocuments={
          canBrowse && environmentId && snapshot
            ? async (server) => {
                const result = await catalog({
                  environmentId,
                  input: { projectId: snapshot.projectId, ...(server && { server }) },
                });
                if (result._tag === "Success") return result.value;
                throw new Error(
                  errorDisplayMessage(squashAtomCommandFailure(result), messages) ??
                    gt`Could not load connected documents.`,
                );
              }
            : undefined
        }
        renderScene={(scene) => <KitchenScene {...scene} />}
        onFile={(file) => {
          if (environmentId) setOpen({ environmentId, file });
        }}
        onDownload={async () => {
          const failure = gt`Could not prepare the download. Try again.`;
          if (!snapshot || !run || !environmentId) throw new Error(failure);
          const result = await download({
            environmentId,
            input: { projectId: snapshot.projectId, objectiveId: run.id },
          });
          if (result._tag === "Failure") {
            throw new Error(
              errorDisplayMessage(squashAtomCommandFailure(result), messages) ?? failure,
            );
          }
          const file = await prepareDownload(result.value).catch(() => null);
          if (!file) throw new Error(failure);
          saveDownload(file);
        }}
        onExport={async () => {
          if (!snapshot || !run || !environmentId || !canExport) {
            throw new Error(gt`This connection cannot save files to the project.`);
          }
          const result = await publish({
            environmentId,
            input: { projectId: snapshot.projectId, objectiveId: run.id },
          });
          if (result._tag === "Failure") {
            if (isAtomCommandOutcomeUnknown(result)) {
              throw new Error(
                gt`The connection closed. Check the project folder before exporting again.`,
              );
            }
            throw new Error(
              errorDisplayMessage(squashAtomCommandFailure(result), messages) ??
                gt`Could not save the files.`,
            );
          }
          return gt`Saved to ${{ directory: result.value.directory }}`;
        }}
      />
      {file && run && environmentId && (
        <Suspense fallback={null}>
          <ArtifactReader
            key={file.id}
            file={file}
            run={run}
            environmentId={environmentId}
            close={() => setOpen(null)}
          />
        </Suspense>
      )}
    </>
  );
}
