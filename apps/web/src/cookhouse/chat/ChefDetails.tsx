import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { linkedThreadFailure } from "@t3tools/client-runtime/linked-thread";
import type { ThreadStructureVisibleTurnItem } from "@t3tools/client-runtime/state/models";
import {
  formatSubagentDisplayTitle,
  resolveSubagentMetadata,
} from "@t3tools/client-runtime/state/subagent-display";
import { promptTitle } from "@t3tools/client-runtime/state/subagentRuntime";
import type { ThreadSubagentOverviewRow } from "@t3tools/client-runtime/state/thread-subagents";
import { subagentRequest } from "@t3tools/client-runtime/state/threads";
import {
  AuthOrchestrationReadScope,
  type OrchestrationV2RemoteTaskChild,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, FilePenLineIcon, XIcon } from "lucide-react";
import { WorkTile } from "./WorkTile";
import { recentWork, assignmentKind } from "./kitchenProgress";
import { AgentElapsed } from "~/components/chat/AgentElapsed";
import { threadRelationshipStatusLabel } from "~/components/chat/ThreadRelationshipIcon";
import { toSubagentElapsedInput } from "~/components/chat/threadSubagentsPanel.logic";
import { Dialog, DialogPortal, useDialogActionInitialFocus } from "~/components/ui/dialog";
import { linkedThreadSurface } from "~/linkedThreadSurface";
import { cn } from "~/lib/utils";
import {
  useAssistantMessageText,
  useQuietThreadVisibleTurnItems,
  useThreadError,
  useThreadStatus,
} from "~/state/entities";
import { useEnvironment } from "~/state/environments";
import { useLinkedThreadView } from "~/state/linkedThreadView";
import { useEnvironmentScope } from "~/state/session";
import { Chef } from "../art/Chef";
import { KitchenButton } from "../ui/KitchenControls";
import kitchen from "../ui/kitchen.module.css";
import styles from "./ChefDetails.module.css";
import { chefFiles, latestChefMessageId } from "./ChefDetails.logic";

interface ChefDetailsProps {
  readonly parent: ScopedThreadRef;
  readonly row: ThreadSubagentOverviewRow;
  readonly onClose: () => void;
  readonly onOpenThread: (() => void) | undefined;
}

function ChefWork({
  row,
  rows,
  message,
  notice,
}: {
  row: ThreadSubagentOverviewRow;
  rows: ReadonlyArray<ThreadStructureVisibleTurnItem>;
  message: string | null;
  notice: string | null;
}) {
  const gt = useGT();
  const { subagent, childShell } = row;
  const firstRequest = rows.find(
    ({ visibility, item }) => visibility !== "inherited" && item.type === "user_message",
  )?.item;
  const task =
    subagent?.prompt.trim() || (firstRequest?.type === "user_message" ? firstRequest.text : null);
  const fallback = childShell?.latestVisibleMessage;
  const result = subagent?.result?.trim();
  const update =
    message?.trim() ||
    (fallback?.role === "assistant" && fallback.text.trim()) ||
    subagent?.progress?.trim();
  const summary = row.active ? update || result : result || update;
  const kind = recentWork(rows) ?? assignmentKind(subagent?.title ?? childShell?.title ?? "");
  const files = chefFiles(rows);
  return (
    <>
      {notice && (
        <p role="status" className="text-sm text-muted-foreground">
          {notice}
        </p>
      )}
      {task && (
        <div className="flex items-start gap-3">
          <span className="block size-11 shrink-0">
            <WorkTile kind={kind} />
          </span>
          <details className="min-w-0 flex-1 self-center">
            <summary className="cursor-pointer font-semibold">
              <T>Assignment</T>
            </summary>
            <p className="mt-2 whitespace-pre-wrap">{task}</p>
          </details>
        </div>
      )}
      {summary && (
        <section className={styles.summary}>
          <h3 className={cn(styles.label, row.status === "failed" && styles.error)}>
            {summary === result ? gt`Result` : gt`Latest update`}
          </h3>
          <p className="whitespace-pre-wrap">{summary}</p>
        </section>
      )}
      {!summary && !notice ? (
        <p className="text-sm text-muted-foreground">
          {row.status === "failed"
            ? gt`The chef failed without reporting a reason.`
            : row.active
              ? gt`Waiting for the first update…`
              : gt`No activity was reported.`}
        </p>
      ) : null}
      {files.length > 0 && (
        <details>
          <summary className="mb-2 cursor-pointer font-semibold">
            <T>Files changed</T> ({files.length})
          </summary>
          <ul className="space-y-1">
            {files.map((path) => (
              <li key={path} className="flex gap-2 font-mono text-xs wrap-anywhere">
                <FilePenLineIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                {path}
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function DirectWork({
  thread,
  row,
}: {
  thread: ScopedThreadRef | null;
  row: ThreadSubagentOverviewRow;
}) {
  const gt = useGT();
  const rows = useQuietThreadVisibleTurnItems(thread);
  const message = useAssistantMessageText(thread, latestChefMessageId(rows));
  const status = useThreadStatus(thread);
  const error = useThreadError(thread);
  const notice = !thread
    ? null
    : (error ??
      (status === "deleted"
        ? gt`This thread was deleted.`
        : status === "cached"
          ? gt`Showing saved activity.`
          : status !== "live"
            ? gt`Loading activity…`
            : null));
  return <ChefWork row={row} rows={rows} message={message} notice={notice} />;
}

function RemoteWork({
  parent,
  row,
  remote,
}: Pick<ChefDetailsProps, "parent" | "row"> & { remote: OrchestrationV2RemoteTaskChild }) {
  const gt = useGT();
  const m = useMessages();
  const via = useEnvironment(parent.environmentId)?.label ?? gt`this environment`;
  const connected = useEnvironment(remote.environmentId)?.connection.phase === "connected";
  const readable = useEnvironmentScope(remote.environmentId, AuthOrchestrationReadScope);
  const direct = connected && readable;
  const { view, error } = useLinkedThreadView(
    null,
    linkedThreadSurface({
      ...remote,
      title: row.subagent?.title ?? null,
      viaEnvironmentId: parent.environmentId,
    }),
    !direct,
  );
  if (direct)
    return <DirectWork row={row} thread={scopeThreadRef(remote.environmentId, remote.threadId)} />;
  const projection = view?.thread.projection;
  const rows = projection?.visibleTurnItems ?? [];
  const item = rows.findLast(
    ({ visibility, item }) => visibility !== "inherited" && item.type === "assistant_message",
  )?.item;
  const notice = error
    ? linkedThreadFailure(error, { via, label: remote.label }, m).detail
    : !projection
      ? gt`Loading remote activity…`
      : null;
  return (
    <ChefWork
      row={row}
      rows={rows}
      message={item?.type === "assistant_message" ? item.text : null}
      notice={notice}
    />
  );
}

export function ChefDetails({ parent, row, onClose, onOpenThread }: ChefDetailsProps) {
  const gt = useGT();
  const m = useMessages();
  const { popupRef, initialFocus } = useDialogActionInitialFocus();
  const readable = useEnvironmentScope(parent.environmentId, AuthOrchestrationReadScope);
  const { subagent, childShell } = row;
  const remote = subagent?.remoteChild;
  const id = row.childThreadId ?? childShell?.id;
  const title = formatSubagentDisplayTitle(
    subagent?.title?.trim() ||
      childShell?.title.trim() ||
      (subagent?.prompt.trim() && promptTitle(subagent.prompt)) ||
      gt`Chef details`,
  );
  const model = resolveSubagentMetadata(
    {
      model: subagent?.executedModel ?? subagent?.model ?? null,
      modelSelection: childShell?.modelSelection ?? subagent?.modelSelection,
    },
    m,
  );
  const request = childShell && subagentRequest(childShell);
  const status =
    request === "approval"
      ? gt`Needs approval`
      : request === "user_input"
        ? gt`Needs input`
        : threadRelationshipStatusLabel(row.status, m);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPortal>
        <DialogPrimitive.Backdrop className={kitchen.backdrop} />
        <DialogPrimitive.Viewport className={kitchen.viewport}>
          <DialogPrimitive.Popup
            ref={popupRef}
            initialFocus={initialFocus}
            className={kitchen.panel}
          >
            <div className={kitchen.panelHeading}>
              <span aria-hidden className={styles.avatar}>
                <Chef id={row.key} status="idle" head={false} />
              </span>
              <div className="min-w-0 flex-1">
                <DialogPrimitive.Title className="line-clamp-2">
                  {readable ? title : gt`Chef details`}
                </DialogPrimitive.Title>
                {readable && (
                  <DialogPrimitive.Description className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <span
                      role="status"
                      className={styles.status}
                      data-state={request ? "request" : row.status}
                    >
                      {status}
                    </span>
                    <AgentElapsed agent={toSubagentElapsedInput(row)} />
                    {model.modelSlug && <span className="line-clamp-2">{model.modelLabel}</span>}
                    {remote && <span className="line-clamp-2">{remote.label}</span>}
                  </DialogPrimitive.Description>
                )}
              </div>
              <DialogPrimitive.Close
                aria-label={gt({ context: "close the kitchen dialog" })`Close`}
                render={<KitchenButton kind="secondary" />}
              >
                <XIcon aria-hidden />
              </DialogPrimitive.Close>
            </div>
            <div className={kitchen.panelBody}>
              {!readable ? (
                <p>
                  <T>You need permission to read this thread.</T>
                </p>
              ) : remote ? (
                <RemoteWork parent={parent} row={row} remote={remote} />
              ) : (
                <DirectWork
                  row={row}
                  thread={id ? scopeThreadRef(parent.environmentId, id) : null}
                />
              )}
            </div>
            {readable && onOpenThread && (
              <div className={styles.footer}>
                <KitchenButton kind="primary" data-slot="dialog-action" onClick={onOpenThread}>
                  <T>Open thread</T>
                  <ArrowUpRightIcon aria-hidden />
                </KitchenButton>
              </div>
            )}
          </DialogPrimitive.Popup>
        </DialogPrimitive.Viewport>
      </DialogPortal>
    </Dialog>
  );
}
