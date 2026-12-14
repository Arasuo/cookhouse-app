import type { CookhouseArtifact, CookhouseRun } from "@t3tools/contracts";
import { parseUrl } from "@t3tools/shared/url";
import { T, useGT } from "gt-react";
import {
  BadgeCheckIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FileTextIcon,
  FolderOutputIcon,
} from "lucide-react";
import { useState } from "react";
import { formatBytes } from "~/lib/formatBytes";
import { DocumentBody } from "../DocumentBody";

import { Calculations } from "./Calculations";
import { KitchenButton, Problem, Stamp, useSubmission } from "./KitchenControls";
import type { KitchenWorkspaceProps } from "./KitchenWorkspace";
import { fileVersions, isLive } from "./kitchen.logic";
import styles from "./kitchen.module.css";

type FileActions = Pick<KitchenWorkspaceProps, "onFile" | "connected">;

function Files({
  files,
  onFile,
  connected,
}: FileActions & { files: readonly CookhouseArtifact[] }) {
  const gt = useGT();
  return (
    <ul className={styles.list}>
      {files.map((file) => (
        <li key={file.id}>
          <KitchenButton kind="row" onClick={() => onFile(file)} disabled={!connected}>
            {file.verified ? (
              <BadgeCheckIcon aria-label={gt`Verified`} />
            ) : (
              <FileTextIcon aria-label={gt`Draft`} />
            )}
            <span className="min-w-0 flex-1">
              <bdi>{file.path}</bdi>
              <span className={styles.metadata}>
                <span>{gt`Version ${{ version: file.version }}`}</span>
                <span>{formatBytes(file.bytes)}</span>
              </span>
            </span>
            <span>{gt({ context: "open a file" })`Open`}</span>
          </KitchenButton>
          {file.checks.length > 0 && (
            <details className={styles.checks}>
              <summary>
                <T>File checks</T> ({file.checks.length})
              </summary>
              <Strings values={file.checks} />
            </details>
          )}
        </li>
      ))}
    </ul>
  );
}

export function Strings({ values }: { values: readonly string[] }) {
  return (
    <ul className="list-disc space-y-1 ps-5">
      {Array.from(new Set(values), (value) => (
        <li key={value} dir="auto">
          {value}
        </li>
      ))}
    </ul>
  );
}

function ReviewAndSources({ run }: { run: CookhouseRun }) {
  return (
    <>
      {run.reviews.length > 0 && (
        <details className={styles.disclosure}>
          <summary>
            <T>Review findings</T> ({run.reviews.length})
          </summary>
          {run.reviews.toReversed().map((review) => (
            <div className={styles.note} key={review.at}>
              <div className={styles.metadata}>
                <strong>{review.passed ? <T>Passed</T> : <T>Changes requested</T>}</strong>
                <Stamp at={review.at} />
              </div>
              <Strings values={review.findings} />
            </div>
          ))}
        </details>
      )}
      {run.evidence.length > 0 && (
        <details className={styles.disclosure}>
          <summary>
            <T>Research sources</T> ({run.evidence.length})
          </summary>
          <ul className="space-y-2">
            {run.evidence.map((entry) => {
              const url = parseUrl(entry.url);
              return (
                <li key={entry.id}>
                  {url?.protocol === "https:" && !url.username && !url.password ? (
                    <a
                      className={styles.source}
                      href={url.href}
                      target="_blank"
                      rel="noreferrer noopener"
                    >
                      <ExternalLinkIcon aria-hidden="true" size={15} />
                      <span>
                        {entry.title || url.hostname}
                        <span className={styles.metadata}>{url.hostname}</span>
                      </span>
                    </a>
                  ) : (
                    <bdi>{entry.title || entry.url}</bdi>
                  )}
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </>
  );
}

function Activity({ run }: { run: CookhouseRun }) {
  const gt = useGT();
  const names = new Map(run.agents.map((agent) => [agent.id, agent.role]));
  names.set("human", gt`You`);
  const calls = run.tasks.reduce((count, task) => count + task.attempts.length, 0);
  const [all, setAll] = useState(false);
  const [messagesOpen, setMessagesOpen] = useState(false);
  const events = all ? run.events : run.events.slice(-15);
  return (
    <>
      {run.references?.length ? (
        <details className={styles.disclosure}>
          <summary>
            <T>Reference files</T> ({run.references.length})
          </summary>
          {run.references.map((item) => (
            <div className={styles.metadata} key={item.id}>
              <bdi>{item.via ? `${item.via} · ${item.name}` : item.name}</bdi>
              <span>{formatBytes(item.bytes)}</span>
            </div>
          ))}
        </details>
      ) : null}
      {run.calculations?.length ? (
        <Calculations proofs={run.calculations} tasks={run.tasks} names={names} />
      ) : null}
      {run.messages.length > 0 && (
        <details
          className={styles.disclosure}
          onToggle={(event) => setMessagesOpen(event.currentTarget.open)}
        >
          <summary>
            <T>Messages</T> ({run.messages.length})
          </summary>
          {messagesOpen &&
            run.messages.toReversed().map((message) => (
              <div key={message.id} className={styles.note}>
                <div className={styles.metadata}>
                  <strong>
                    {names.get(message.from) ?? message.from} →{" "}
                    {names.get(message.to) ?? message.to}
                  </strong>
                  <Stamp at={message.at} short />
                </div>
                <p className="whitespace-pre-wrap" dir="auto">
                  {message.text}
                </p>
              </div>
            ))}
        </details>
      )}
      <details className={styles.disclosure}>
        <summary>
          <T>Kitchen activity</T> ({run.events.length})
        </summary>
        <div className={styles.metadata}>
          <span>{gt`${{ calls }} of ${{ limit: run.policy.maxCalls }} model calls`}</span>
          <span>{gt`${{ minutes: run.policy.minutes }} min limit`}</span>
        </div>
        <ol>
          {events.toReversed().map((event) => (
            <li className={styles.event} key={event.number}>
              <Stamp at={event.at} short />
              <span dir="auto">{event.detail}</span>
            </li>
          ))}
        </ol>
        {!all && events.length < run.events.length && (
          <KitchenButton kind="secondary" onClick={() => setAll(true)}>
            <T>Show earlier activity</T>
          </KitchenButton>
        )}
      </details>
    </>
  );
}

export function RunResults({
  run,
  connected,
  canOperate,
  onFile,
  onDownload,
  onExport,
}: FileActions &
  Pick<KitchenWorkspaceProps, "canOperate" | "onExport" | "onDownload"> & { run: CookhouseRun }) {
  const gt = useGT();
  const files = fileVersions(run.artifacts);
  const { busy, error, submit } = useSubmission();
  const download = useSubmission();
  const [exported, setExported] = useState<string | null>(null);
  const completed = run.status === "completed";
  const verified =
    completed && run.tasks.some((task) => task.kind === "coordinate" && task.verified);
  const draft = run.tasks.find((task) => task.kind === "coordinate")?.summary;

  return (
    <div className={styles.stack}>
      {run.result && (
        <section className={styles.result}>
          <h2>
            {verified ? (
              <>
                <BadgeCheckIcon aria-hidden="true" />
                <T>Verified result</T>
              </>
            ) : (
              <T>Result</T>
            )}
          </h2>
          <DocumentBody text={run.result} compact />
        </section>
      )}
      {!run.result && draft && (
        <details className={styles.disclosure} open={!isLive(run.status)}>
          <summary>
            <T>Draft summary</T>
          </summary>
          <p className="whitespace-pre-wrap" dir="auto">
            {draft}
          </p>
        </details>
      )}
      {files.verified.length > 0 && (
        <section className={styles.stack}>
          <div className={styles.sectionHeading}>
            <h2>
              <T>Verified files</T>
            </h2>
            {completed && !files.drafts.length && (
              <div className={styles.actions}>
                {canOperate && (
                  <KitchenButton
                    kind="secondary"
                    disabled={!connected || busy}
                    onClick={() => {
                      setExported(null);
                      void submit(async () => setExported(await onExport()));
                    }}
                  >
                    <FolderOutputIcon aria-hidden="true" />
                    {busy ? <T>Exporting…</T> : <T>Export files</T>}
                  </KitchenButton>
                )}
                <KitchenButton
                  kind="primary"
                  disabled={!connected || download.busy}
                  onClick={() => void download.submit(onDownload)}
                >
                  <DownloadIcon aria-hidden="true" />
                  {download.busy ? (
                    <T>Preparing…</T>
                  ) : files.verified.length > 1 ? (
                    <T>Download ZIP</T>
                  ) : (
                    <T>Download</T>
                  )}
                </KitchenButton>
              </div>
            )}
          </div>
          {exported !== null && (
            <p role="status" className={styles.success}>
              {exported || gt`Export complete.`}
            </p>
          )}
          <Problem message={error} />
          <Problem message={download.error} />
          <Files files={files.verified} connected={connected} onFile={onFile} />
        </section>
      )}
      {files.drafts.length > 0 && (
        <section className={styles.stack}>
          <h2>
            <T>Draft files</T>
          </h2>
          <p className={styles.hint}>
            <T>These files haven’t passed review. You can inspect each draft.</T>
          </p>
          <Files files={files.drafts} connected={connected} onFile={onFile} />
        </section>
      )}
      {files.earlier.length > 0 && (
        <details className={styles.disclosure}>
          <summary>
            <T>Earlier versions</T> ({files.earlier.length})
          </summary>
          <Files files={files.earlier} connected={connected} onFile={onFile} />
        </details>
      )}
      <ReviewAndSources run={run} />
      <Activity run={run} />
    </div>
  );
}
