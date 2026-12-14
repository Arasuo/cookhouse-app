import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { CookhouseArtifact, CookhouseRun, EnvironmentId } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { CopyIcon, DownloadIcon, FileDownIcon } from "lucide-react";
import { useState } from "react";
import { formatBytes } from "~/lib/formatBytes";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { ArtifactBody, hasPreview } from "./ArtifactBody";
import { saveDownload } from "./download";
import { KitchenButton, KitchenDialog, Problem, Stamp, useSubmission } from "./ui/KitchenControls";
import styles from "./ui/kitchen.module.css";

function save(path: string, content: string | Uint8Array) {
  const name = path.split("/").at(-1) ?? path;
  saveDownload(
    typeof content === "string"
      ? new File([content], name, { type: "application/octet-stream" })
      : new File([Uint8Array.from(content)], name, { type: "application/pdf" }),
  );
}

export default function ArtifactReader({
  file,
  run,
  environmentId,
  close,
}: {
  file: CookhouseArtifact;
  run: CookhouseRun;
  environmentId: EnvironmentId;
  close: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [source, setSource] = useState(false);
  const [copy, setCopy] = useState<"copied" | "failed" | null>(null);
  const print = useAtomCommand(serverEnvironment.cookhousePrint, { reportFailure: false });
  const canPrint = useAtomValue(serverEnvironment.cookhousePrint.permissionAtom(environmentId));
  const printing = useSubmission();
  const author = run.agents.find((agent) => agent.id === file.author);
  const { data, error, refresh } = useEnvironmentQuery(
    serverEnvironment.cookhouseFile({
      environmentId,
      input: {
        projectId: run.projectId,
        objectiveId: run.id,
        artifactId: file.id,
      },
    }),
    messages,
  );
  const record =
    data?.artifact.id === file.id && data.artifact.digest === file.digest ? data : null;
  return (
    <KitchenDialog title={file.path} close={close} wide>
      <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-2">
        <div className={styles.metadata}>
          <strong>{file.verified ? <T>Verified</T> : <T>Draft</T>}</strong>
          <span>{gt`Version ${{ version: file.version }}`}</span>
          {author && <bdi>{author.role}</bdi>}
          <span>{formatBytes(file.bytes)}</span>
          <Stamp at={file.createdAt} short />
        </div>
        {hasPreview(file.path) && (
          <KitchenButton kind="secondary" onClick={() => setSource(!source)}>
            {source ? <T>Preview</T> : <T>View source</T>}
          </KitchenButton>
        )}
      </div>
      <div className={styles.reader}>
        {error ? (
          <div className="space-y-2 p-4">
            <Problem message={error} />
            <KitchenButton kind="secondary" onClick={refresh}>
              <T>Try again</T>
            </KitchenButton>
          </div>
        ) : record ? (
          <ArtifactBody path={file.path} content={record.content} source={source} />
        ) : (
          <p className="p-5" role="status">
            <T>Opening file…</T>
          </p>
        )}
      </div>
      <Problem message={printing.error} />
      {record && (
        <div className="flex flex-wrap items-center justify-end gap-2 px-4 py-3">
          <span className="me-auto text-sm" role="status">
            {copy === "copied" ? (
              <T>Copied</T>
            ) : copy === "failed" ? (
              <T>Copy failed. Select the text to copy it.</T>
            ) : null}
          </span>
          <KitchenButton
            kind="secondary"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(record.content);
                setCopy("copied");
              } catch {
                setCopy("failed");
              }
            }}
          >
            <CopyIcon aria-hidden="true" />
            <T>Copy text</T>
          </KitchenButton>
          {file.verified && canPrint && /\.(?:md|markdown|txt|text|html?)$/i.test(file.path) && (
            <KitchenButton
              kind="secondary"
              disabled={printing.busy}
              onClick={() => {
                void printing.submit(async () => {
                  const result = await print({
                    environmentId,
                    input: { projectId: run.projectId, objectiveId: run.id, artifactId: file.id },
                  });
                  if (result._tag === "Failure") {
                    throw new Error(
                      errorDisplayMessage(squashAtomCommandFailure(result), messages) ??
                        gt`Could not prepare the PDF.`,
                    );
                  }
                  save(file.path.replace(/\.[^.]+$/, ".pdf"), result.value.data);
                });
              }}
            >
              <FileDownIcon aria-hidden="true" />
              {printing.busy ? <T>Preparing PDF…</T> : <T>Save PDF</T>}
            </KitchenButton>
          )}
          <KitchenButton kind="primary" onClick={() => save(file.path, record.content)}>
            <DownloadIcon aria-hidden="true" />
            {file.verified ? <T>Download</T> : <T>Download draft</T>}
          </KitchenButton>
        </div>
      )}
    </KitchenDialog>
  );
}
