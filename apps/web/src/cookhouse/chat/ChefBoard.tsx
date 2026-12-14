import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { SideThreadOpenIntent } from "@t3tools/client-runtime/side-thread";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { ThreadStructure } from "@t3tools/client-runtime/state/models";
import { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";
import {
  deriveThreadSubagentsOverview,
  type ThreadSubagentOverviewRow,
} from "@t3tools/client-runtime/state/thread-subagents";
import { resolveActiveThreadRun } from "@t3tools/client-runtime/state/thread-workflows";
import { subagentRequest } from "@t3tools/client-runtime/state/threads";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type NodeId,
  type OrchestrationV2ThreadShell,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import { truncate } from "@t3tools/shared/String";
import { T, useGT, useMessages } from "gt-react";
import {
  ChevronRightIcon,
  HistoryIcon,
  MessageCircleIcon,
  PauseIcon,
  PlayIcon,
} from "lucide-react";
import { type CSSProperties, useState } from "react";
import { threadRelationshipStatusLabel } from "~/components/chat/ThreadRelationshipIcon";
import { cn } from "~/lib/utils";
import {
  useAssistantMessageText,
  useHiddenThreadKeys,
  useQuietThreadVisibleTurnItems,
  useThreadStatus,
} from "~/state/entities";
import { useLinkedThreadOpener } from "~/state/linkedThreadView";
import { useEnvironmentScope } from "~/state/session";
import { Chef } from "../art/Chef";
import herbCart from "../art/herb-cart.svg?inline";
import marketCart from "../art/market-cart.svg?inline";
import { teamName } from "./teamName";
import { kitchenCrews } from "./kitchenCrews";
import { KitchenScene, MiniKitchen } from "../art/KitchenScene";
import { KitchenButton, KitchenDialog } from "../ui/KitchenControls";
import { KitchenMark } from "../ui/KitchenMark";
import kitchen from "../ui/kitchen.module.css";
import styles from "./ChefBoard.module.css";
import { ChefDetails } from "./ChefDetails";
import { HeadChefMessages, type MessageActions } from "./HeadChefMessages";
import { KitchenGallery } from "./KitchenGallery";
import { KitchenUsage } from "./KitchenUsage";
import { chefAction, ideaFilter, kitchenProgress, phaseNames, recentWork } from "./kitchenProgress";

const carts = {
  "--herb-cart": `url("${herbCart}")`,
  "--market-cart": `url("${marketCart}")`,
} as CSSProperties;

interface BoardProps {
  readonly parent: ScopedThreadRef;
  readonly projection: ThreadStructure | null;
  readonly shells: ReadonlyArray<OrchestrationV2ThreadShell>;
  readonly reopened: ReadonlySet<NodeId>;
  readonly working: boolean;
  readonly pending: boolean;
  readonly startingIdea: string | null;
  readonly cwd: string | undefined;
  readonly finding: boolean;
  readonly actions: MessageActions;
  readonly onOpenThread: (
    id: ThreadId,
    environment?: EnvironmentId,
    intent?: SideThreadOpenIntent,
  ) => void;
}

function useVisibility() {
  const [visible, setVisible] = useState(typeof IntersectionObserver === "undefined");
  const observe = (element: HTMLElement | null) => {
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) =>
      setVisible(entry?.isIntersecting === true),
    );
    observer.observe(element);
    return () => observer.disconnect();
  };
  return { visible, observe };
}

function ChefAction({ thread }: { thread: ScopedThreadRef | null }) {
  const m = useMessages();
  const { visible, observe } = useVisibility();
  const target = visible ? thread : null;
  const rows = useQuietThreadVisibleTurnItems(target);
  const live = useThreadStatus(target) === "live";
  const action = m(chefAction(live ? rows : []));
  return (
    <span ref={observe} key={action}>
      {action}
    </span>
  );
}

function Job({
  row,
  title,
  label,
  onSelect,
}: {
  row: ThreadSubagentOverviewRow;
  title: string;
  label: string;
  onSelect: (key: string) => void;
}) {
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      aria-label={title}
      aria-description={label}
      onClick={() => onSelect(row.key)}
      className={styles.ticket}
      data-status={row.status}
    >
      <span className={styles.avatar}>
        <Chef id={row.key} status="idle" head={false} />
      </span>
      <span className="min-w-0 flex-1">
        <span className={styles.state}>{label}</span>
        <bdi className="line-clamp-2 font-bold text-(--ink)">{title}</bdi>
      </span>
      <ChevronRightIcon aria-hidden className="size-4 shrink-0 self-center" />
    </button>
  );
}

export function ChefBoard({
  parent,
  projection,
  shells,
  reopened,
  working,
  pending,
  startingIdea,
  cwd,
  finding,
  actions,
  onOpenThread,
}: BoardProps) {
  const gt = useGT();
  const m = useMessages();
  const hidden = useHiddenThreadKeys();
  const readable = useEnvironmentScope(parent.environmentId, AuthOrchestrationReadScope);
  const threadStatus = useThreadStatus(parent);
  const live = threadStatus === "live" || (projection === null && startingIdea !== null);
  const [motion, setMotion] = useState(true);
  const [history, setHistory] = useState(false);
  const [letters, setLetters] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const rows =
    projection && readable
      ? deriveThreadSubagentsOverview({
          currentThreadId: parent.threadId,
          projection,
          shells,
          reopenedRemoteTaskIds: reopened,
          isThreadHidden: (threadId) =>
            hidden.has(threadKey({ environmentId: parent.environmentId, threadId })),
          resolve: m,
        }).rows
      : [];
  const current = rows.find((row) => row.key === selected);
  const remote = useLinkedThreadOpener(
    parent,
    current?.subagent?.remoteChild,
    current?.subagent?.title ?? null,
  );
  const active = rows.filter((row) => row.active);
  const past = rows.length - active.length;
  const run =
    projection &&
    (resolveActiveThreadRun(projection) ??
      projection.runs.findLast((r) => r.status !== "rolled_back"));
  const items = projection?.visibleTurnItems ?? [];
  const isIdea = ideaFilter(projection);
  const requestIndex = items.findLastIndex(isIdea);
  const preview = (() => {
    if (startingIdea !== null) return;
    for (let index = items.length - 1; index > requestIndex; index--) {
      const { item, visibility } = items[index]!;
      if (
        visibility !== "inherited" &&
        item.type === "dynamic_tool" &&
        item.status === "completed"
      ) {
        const render = htmlRenderFromToolItem(item);
        if (render) return render;
      }
    }
  })();
  const progress = kitchenProgress({
    status: run?.status,
    working,
    pending,
    hasWorkers: active.length > 0,
    starting: startingIdea !== null,
    work: recentWork(items, requestIndex),
  });
  const { phase } = progress;
  const animate = motion && live && progress.active;
  const answer =
    startingIdea === null && (phase === "ready" || progress.active)
      ? items.findLast(
          ({ item, visibility }, index) =>
            index > requestIndex &&
            visibility !== "inherited" &&
            item.type === "assistant_message" &&
            item.status === "completed" &&
            (phase !== "ready" || item.phase !== "commentary"),
        )?.item
      : null;
  const reply = useAssistantMessageText(parent, answer?.id)
    ?.trim()
    .slice(0, 1024)
    .replace(/!?\[([^\]\n]*)\]\([^\n)]*\)/g, "$1")
    .replace(/^#{1,6}\s+|[*`]{1,3}/g, "")
    .trim();
  if (!readable)
    return (
      <div className={kitchen.workspace}>
        <T>You need permission to read this thread.</T>
      </div>
    );
  const open = () => {
    setSelected(null);
    setHistory(false);
    if (current?.childThreadId) onOpenThread(current.childThreadId, undefined, "panel");
    else remote?.open("panel");
  };
  const details = current && (
    <ChefDetails
      key={current.key}
      parent={parent}
      row={current}
      onClose={() => setSelected(null)}
      onOpenThread={current.childThreadId || remote ? open : undefined}
    />
  );
  const ticket = (row: ThreadSubagentOverviewRow) => {
    const { subagent, childShell } = row;
    const title = formatSubagentDisplayTitle(
      subagent?.title?.trim() || childShell?.title.trim() || gt`Chef`,
    );
    const attention = childShell && subagentRequest(childShell);
    const label =
      !live && row.active
        ? gt`Saved`
        : attention === "approval"
          ? gt`Needs approval`
          : attention
            ? gt`Needs input`
            : threadRelationshipStatusLabel(row.status, m);
    const status = !live
      ? "idle"
      : attention
        ? "waiting"
        : row.status === "pending"
          ? "queued"
          : row.status;
    return { row, title, label, status };
  };
  const tickets = active.map(ticket);
  const crews = kitchenCrews(rows);
  const leads = tickets.filter(({ row }) => crews.has(row.key));
  const rooms = Math.max(leads.length, 3);
  const portrait = ({ row, title, status, label }: ReturnType<typeof ticket>) => ({
    id: row.key,
    name: title,
    status,
    bubble: !live ? null : status === "running" ? (
      <ChefAction
        thread={
          row.childThreadId && !row.subagent?.remoteChild
            ? scopeThreadRef(parent.environmentId, row.childThreadId)
            : null
        }
      />
    ) : (
      <span>{label}</span>
    ),
  });
  const heading = !live
    ? gt`Saved activity`
    : run?.status === "failed" && phase === "stopped"
      ? gt`Failed`
      : m(phaseNames[phase]);
  const headAction =
    !live || !progress.active || phase === "setup" ? heading : m(chefAction(items));
  const motionLabel = motion ? gt`Pause animations` : gt`Resume animations`;
  const openHead = () => setLetters(true);
  const headStatus = !live
    ? "idle"
    : progress.active
      ? "running"
      : phase === "ready"
        ? "completed"
        : phase === "waiting"
          ? "waiting"
          : run?.status === "failed"
            ? "failed"
            : "cancelled";
  return (
    <section
      aria-label={gt`Cookhouse`}
      className={cn(kitchen.workspace, styles.board)}
      data-cookhouse-board=""
      data-phase={phase}
    >
      <header className={styles.bar}>
        <div className={styles.badge}>
          <KitchenMark />
          <span role="status" className={styles.summary} data-working={live && progress.active}>
            {heading}
          </span>
        </div>
        <KitchenUsage />
        <KitchenGallery
          parent={projection ? parent : null}
          cwd={cwd}
          actions={actions}
          preview={preview}
        />
        {live && progress.active && (
          <KitchenButton
            kind="secondary"
            title={motionLabel}
            aria-label={motionLabel}
            onClick={() => setMotion(!motion)}
          >
            {motion ? <PauseIcon aria-hidden /> : <PlayIcon aria-hidden />}
          </KitchenButton>
        )}
        {past > 0 && (
          <KitchenButton
            kind="secondary"
            aria-haspopup="dialog"
            aria-label={gt`Show chef history`}
            onClick={() => setHistory(true)}
          >
            <HistoryIcon aria-hidden />
            <span className={styles.historyLabel}>
              <T>History</T>
            </span>
            {past}
          </KitchenButton>
        )}
        <KitchenButton
          kind="secondary"
          aria-haspopup="dialog"
          aria-label={gt`Head chef messages`}
          onClick={openHead}
        >
          <MessageCircleIcon aria-hidden />
          <span className={styles.historyLabel}>
            <T>Messages</T>
          </span>
        </KitchenButton>
      </header>
      <div className={styles.floor} data-rooms={rooms}>
        <KitchenScene
          coordinator={{ id: "head", name: gt`Head chef`, status: headStatus }}
          speech={
            <>
              <strong>{headAction}</strong>
              {reply && <bdi className="line-clamp-3">{truncate(reply, 145)}</bdi>}
            </>
          }
          phase={phase}
          motion={animate}
          stations={[]}
          onSelect={openHead}
        />
        <div className={styles.counters} style={carts}>
          {Array.from({ length: rooms }, (_, index) => {
            const lead = leads[index];
            const crew = lead && crews.get(lead.row.key);
            return (
              <MiniKitchen
                key={lead?.row.key ?? `standby-${index}`}
                number={index + 1}
                team={m(teamName(lead?.title, index))}
                lead={lead && portrait(lead)}
                workers={crew?.map((row) => portrait(ticket(row))) ?? []}
                motion={animate}
                selectedId={current?.key}
                onSelect={setSelected}
              />
            );
          })}
        </div>
      </div>
      {history && past > 0 ? (
        <KitchenDialog title={gt`History`} close={() => setHistory(false)}>
          <div className={kitchen.list}>
            {rows
              .filter((row) => !row.active)
              .map((row) => (
                <Job key={row.key} {...ticket(row)} onSelect={setSelected} />
              ))}
          </div>
          {details}
        </KitchenDialog>
      ) : (
        details
      )}
      {(letters || finding) && (
        <HeadChefMessages
          parent={parent}
          cwd={cwd}
          finding={finding}
          startingIdea={startingIdea}
          actions={actions}
          close={() => setLetters(false)}
        />
      )}
    </section>
  );
}
