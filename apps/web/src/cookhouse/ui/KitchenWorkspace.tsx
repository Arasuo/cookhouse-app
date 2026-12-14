import {
  DEFAULT_COOKHOUSE_POLICY,
  ProjectId,
  type CookhouseArtifact,
  type CookhouseCommand,
  type CookhousePolicy,
  type CookhouseSnapshot,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  BookOpenIcon,
  ChevronDownIcon,
  HistoryIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  TimerIcon,
} from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { Textarea } from "~/components/ui/textarea";
import { randomUUID as lanUUID } from "~/lib/utils";
import { KitchenChef } from "./KitchenChef";
import { KitchenButton, KitchenDialog, Problem, useSubmission, type Send } from "./KitchenControls";
import { KitchenMark, Sparkle } from "./KitchenMark";
import { KitchenSettings } from "./KitchenSettings";
import type { BrowseDocuments } from "./ConnectedDocuments";
import { History, Memory, Projects } from "./ProjectPanels";
import { RunHeader } from "./RunHeader";
import { RunResults } from "./RunResults";
import { AddFiles, References, useReferences } from "./References";
import { isLive, kitchenCrew } from "./kitchen.logic";
import styles from "./kitchen.module.css";

type Chef = { id: string; name: string; status: string; helping?: string; chefKey?: string };

export type KitchenWorkspaceProps = {
  snapshot: CookhouseSnapshot | null;
  projects: readonly { id: string; name: string }[];
  projectId: string | null;
  connected: boolean;
  canOperate: boolean;
  canExport: boolean;
  browseDocuments?: BrowseDocuments | undefined;
  loading: boolean;
  error: string | null;
  onProject: (id: string | null) => void;
  onHistory: (objectiveId: string | null) => void;
  onCommand: (command: CookhouseCommand) => Promise<void>;
  onFile: (file: CookhouseArtifact) => void;
  onDownload: () => Promise<void>;
  onExport: () => Promise<string>;
  onAdvanced: () => void;
  onProviders: () => void;
  renderScene: (props: {
    coordinator: Chef;
    stations: readonly { id: string; name: string; chefs: readonly Chef[] }[];
    selectedId?: string | undefined;
    onSelect: (id: string) => void;
  }) => ReactNode;
};

type Panel = "projects" | "history" | "memory" | "settings" | "chef";

function Header({ name, show }: { name: string; show: (key: Panel) => void }) {
  const gt = useGT();
  return (
    <header className={styles.header}>
      <div className="drag-region">
        <KitchenMark />
        <KitchenButton
          kind="project"
          aria-label={gt`Switch project, current project ${{ name }}`}
          title={name}
          aria-haspopup="dialog"
          onClick={() => show("projects")}
        >
          <bdi className="truncate">{name}</bdi>
          <ChevronDownIcon aria-hidden="true" />
        </KitchenButton>
        <nav className={styles.navigation} aria-label={gt`Kitchen tools`}>
          <KitchenButton
            aria-label={gt`History`}
            aria-haspopup="dialog"
            onClick={() => show("history")}
          >
            <HistoryIcon aria-hidden="true" />
            <span>
              <T>History</T>
            </span>
          </KitchenButton>
          <KitchenButton
            aria-label={gt`Memory`}
            aria-haspopup="dialog"
            onClick={() => show("memory")}
          >
            <BookOpenIcon aria-hidden="true" />
            <span>
              <T>Memory</T>
            </span>
          </KitchenButton>
          <KitchenButton
            title={gt`Kitchen settings`}
            aria-label={gt`Kitchen settings`}
            aria-haspopup="dialog"
            onClick={() => show("settings")}
          >
            <SettingsIcon aria-hidden="true" />
          </KitchenButton>
        </nav>
      </div>
    </header>
  );
}

function IdeaComposer({
  initial,
  policy,
  send,
  disabled,
  settings,
  error,
}: {
  initial: string;
  policy: CookhousePolicy;
  send: Send;
  disabled: boolean;
  settings: () => void;
  error: string | null;
}) {
  const gt = useGT();
  const [idea, setIdea] = useState(initial);
  const references = useReferences(policy.resources);
  const submission = useSubmission();
  const input = useRef<HTMLTextAreaElement>(null);
  return (
    <div className={styles.composer}>
      <h1 className={styles.question}>
        <Sparkle />
        <T>What should we make?</T>
        <Sparkle />
      </h1>
      <form
        className={styles.ticket}
        onDragOver={(event) => {
          if (event.dataTransfer.types.includes("Files")) event.preventDefault();
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          if (!disabled && !submission.busy)
            void references.add(Array.from(event.dataTransfer.files));
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (disabled || submission.busy || references.loading) return;
          if (!idea.trim()) {
            input.current?.focus();
            return;
          }
          void submission.submit(() =>
            send({
              action: "start",
              idea: idea.trim(),
              ...((references.items.length || policy.resources?.length) && {
                ...(references.items.length && {
                  references: references.items.map(({ name, content }) => ({ name, content })),
                }),
                allowWebWithReferences: policy.research && references.allowWeb,
              }),
            }),
          );
        }}
      >
        <Textarea
          unstyled
          required
          ref={input}
          dir="auto"
          rows={2}
          maxLength={12000}
          value={idea}
          readOnly={submission.busy}
          aria-label={gt`Your idea`}
          placeholder={gt`Describe an idea, a problem to solve, or something to build…`}
          onChange={(event) => setIdea(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.metaKey || event.ctrlKey) &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }}
        />
        <References
          selection={references}
          research={policy.research}
          disabled={disabled || submission.busy}
        />
        <div className={styles.ticketBar}>
          <div className={styles.ticketTools}>
            <AddFiles selection={references} disabled={disabled || submission.busy} />
            <KitchenButton aria-haspopup="dialog" title={gt`Model and limits`} onClick={settings}>
              <SlidersHorizontalIcon aria-hidden="true" />
              <bdi className="truncate">{policy.preferred?.model ?? gt`Auto model`}</bdi>
              <span className={styles.timeLimit}>
                <TimerIcon aria-hidden="true" />
                {gt`${{ minutes: policy.minutes }} min`}
              </span>
            </KitchenButton>
          </div>
          <KitchenButton
            type="submit"
            kind="launch"
            disabled={disabled || submission.busy || references.loading}
            aria-keyshortcuts="Control+Enter Meta+Enter"
            title={gt`Start with Ctrl or ⌘ + Enter`}
          >
            {submission.busy ? <T>Starting…</T> : <T>Start cooking</T>}
            <svg viewBox="0 0 14 12" shapeRendering="crispEdges" aria-hidden="true">
              <path
                fill="currentColor"
                d="M6 0h2v2h2v2h2v1h2v2h-2v1h-2v2H8v2H6v-2h1V8h2V7H0V5h9V4H7V2H6z"
              />
            </svg>
          </KitchenButton>
        </div>
      </form>
      <Problem message={submission.error === error ? null : submission.error} />
    </div>
  );
}

export function KitchenWorkspace({
  snapshot,
  projects,
  projectId,
  connected,
  canOperate,
  canExport,
  browseDocuments,
  loading,
  error,
  onProject,
  onHistory,
  onCommand,
  onFile,
  onDownload,
  onExport,
  onProviders,
  onAdvanced,
  renderScene,
}: KitchenWorkspaceProps) {
  const gt = useGT();
  const [panel, setPanel] = useState<Panel | null>(null);
  const [selected, setSelected] = useState<string | undefined>();
  const [freshPolicy, setFreshPolicy] = useState<CookhousePolicy | null>(null);
  const [composer, setComposer] = useState<{ after: string; initial: string } | null>(null);
  const [draftKey, setDraftKey] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const current = snapshot?.run ?? null;
  const latest = snapshot?.history[0];
  const historical = latest && current && latest.id !== current.id;
  const activeElsewhere = historical && isLive(latest.status);
  const composing = Boolean(
    current && !isLive(current.status) && !activeElsewhere && composer?.after === current.id,
  );
  const run = composing ? null : current;
  const policy = freshPolicy ?? snapshot?.profile.policy ?? DEFAULT_COOKHOUSE_POLICY;
  const name =
    projects.find((item) => item.id === projectId)?.name ??
    (projectId ? gt`Project` : gt`New kitchen`);
  const crew = kitchenCrew(
    composing && snapshot ? { ...snapshot, run: null } : snapshot,
    gt`Head chef`,
  );
  const disabled =
    loading || submitting || !connected || !canOperate || (projectId !== null && snapshot === null);
  const close = () => setPanel(null);
  const chooseChef = (id: string) => {
    setSelected(id);
    setPanel("chef");
  };
  const send: Send = (command) => {
    const pending = onCommand({
      ...command,
      ...(command.action === "start" && (!snapshot || freshPolicy) && { policy }),
      projectId: snapshot?.projectId ?? ProjectId.make(projectId ?? "new"),
      // oxlint-disable-next-line effecttsgo/crypto-random-uuid -- Use Web Crypto here, falling back to the client helper for plain HTTP LAN connections.
      requestId: typeof crypto.randomUUID === "function" ? crypto.randomUUID() : lanUUID(),
    });
    setSubmitting(true);
    return pending
      .then(() => {
        if (command.action === "start") setFreshPolicy(null);
      })
      .finally(() => setSubmitting(false));
  };
  const resetView = () => {
    close();
    setComposer(null);
    scroll.current?.scrollTo(0, 0);
  };
  const history = (id: string | null) => {
    resetView();
    onHistory(id);
  };
  const titles = {
    projects: gt`Projects`,
    history: gt`Idea history`,
    settings: gt`Kitchen settings`,
    memory: gt`Project memory`,
    chef: run ? gt`Meet the chefs` : gt`Head chef`,
  };
  const scene = (
    <div className={styles.scene}>
      {renderScene({
        ...crew,
        selectedId: panel === "chef" ? selected : undefined,
        onSelect: chooseChef,
      })}
    </div>
  );
  return (
    <div className={styles.workspace}>
      <Header name={name} show={setPanel} />
      <div ref={scroll} className={styles.scroll}>
        <main className={styles.main} data-home={!run}>
          <Problem message={error} />
          {loading && !submitting ? (
            <p role="status" className={styles.hint}>
              <T>Opening the kitchen…</T>
            </p>
          ) : !connected && !error ? (
            <p role="status" className={styles.hint}>
              <T>Offline. Reconnect to send changes.</T>
            </p>
          ) : !canOperate && !error && !submitting ? (
            <p role="status" className={styles.readOnly}>
              <T>View only</T>
            </p>
          ) : null}
          {composing ? (
            <KitchenButton onClick={resetView}>
              <ArrowLeftIcon aria-hidden="true" />
              <T>Back to results</T>
            </KitchenButton>
          ) : historical ? (
            <KitchenButton kind="secondary" onClick={() => history(null)}>
              <ArrowLeftIcon aria-hidden="true" />
              {activeElsewhere ? <T>Back to active idea</T> : <T>Back to latest idea</T>}
            </KitchenButton>
          ) : null}
          {!run ? (
            <>
              {scene}
              <IdeaComposer
                key={draftKey}
                initial={composer?.initial ?? ""}
                send={send}
                disabled={disabled}
                policy={policy}
                settings={() => setPanel("settings")}
                error={error}
              />
            </>
          ) : (
            <>
              <RunHeader
                key={run.id}
                commandError={error}
                run={run}
                send={send}
                disabled={disabled}
                chooseChef={() => chooseChef(crew.coordinator.id)}
                onProviders={onProviders}
                onNew={
                  activeElsewhere
                    ? null
                    : (initial) => {
                        setComposer({ after: run.id, initial });
                        scroll.current?.scrollTo(0, 0);
                      }
                }
              />
              {isLive(run.status) && scene}
              <RunResults
                key={`results-${run.id}`}
                run={run}
                connected={connected}
                canOperate={canOperate && canExport}
                onFile={onFile}
                onDownload={onDownload}
                onExport={onExport}
              />
              {!isLive(run.status) && (
                <details className={styles.disclosure}>
                  <summary>
                    <T>View kitchen</T>
                  </summary>
                  {scene}
                </details>
              )}
            </>
          )}
        </main>
      </div>
      {panel && (
        <KitchenDialog title={titles[panel]} close={close}>
          {panel === "projects" && (
            <Projects
              projects={projects}
              projectId={projectId}
              onProject={(id) => {
                resetView();
                if (id !== projectId) {
                  setDraftKey((key) => key + 1);
                  setFreshPolicy(null);
                }
                onProject(id);
              }}
            />
          )}
          {panel === "history" && (
            <History
              snapshot={snapshot}
              onHistory={history}
              onSwitch={() => setPanel("projects")}
            />
          )}
          {panel === "memory" && <Memory snapshot={snapshot} disabled={disabled} send={send} />}
          {panel === "settings" && (
            <KitchenSettings
              browseDocuments={browseDocuments}
              policy={policy}
              snapshot={snapshot}
              disabled={disabled}
              send={send}
              onSave={(next) => {
                setFreshPolicy(snapshot ? null : next);
                close();
              }}
              onAdvanced={onAdvanced}
              onProviders={onProviders}
            />
          )}
          {panel === "chef" && (
            <KitchenChef
              selectedId={selected ?? crew.coordinator.id}
              run={run}
              candidates={snapshot?.providers ?? []}
              onSelect={chooseChef}
              disabled={disabled}
              send={send}
            />
          )}
        </KitchenDialog>
      )}
    </div>
  );
}
