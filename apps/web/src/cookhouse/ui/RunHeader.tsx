import type { CookhouseRun } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  ChefHatIcon,
  CompassIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  SquareIcon,
} from "lucide-react";
import { useState } from "react";

import { Textarea } from "~/components/ui/textarea";
import {
  KitchenButton,
  KitchenDialog,
  Problem,
  Status,
  type Send,
  useSubmission,
} from "./KitchenControls";
import { isLive } from "./kitchen.logic";
import styles from "./kitchen.module.css";

function Steer({
  run,
  disabled,
  send,
  close,
}: {
  run: CookhouseRun;
  disabled: boolean;
  send: Send;
  close: () => void;
}) {
  const gt = useGT();
  const [text, setText] = useState("");
  const { busy, error, submit } = useSubmission();
  return (
    <KitchenDialog title={gt`Steer the kitchen`} close={close}>
      <p className={styles.hint}>
        <T>
          The chefs will stop their current calls and read your guidance before continuing. Saved
          work stays available.
        </T>
      </p>
      <form
        className={styles.stack}
        onSubmit={(event) => {
          event.preventDefault();
          if (disabled || busy || !text.trim()) return;
          void submit(
            () => send({ action: "steer", objectiveId: run.id, text: text.trim() }),
            close,
          );
        }}
      >
        <Textarea
          aria-label={gt`Guidance for the head chef`}
          placeholder={gt`What should change?`}
          maxLength={4000}
          rows={4}
          value={text}
          onChange={(event) => setText(event.currentTarget.value)}
          disabled={busy}
        />
        <Problem message={error} />
        <KitchenButton kind="primary" type="submit" disabled={disabled || busy || !text.trim()}>
          <T>Send guidance</T>
        </KitchenButton>
      </form>
    </KitchenDialog>
  );
}

export function RunHeader({
  run,
  send,
  disabled,
  commandError,
  chooseChef,
  onNew,
  onProviders,
}: {
  run: CookhouseRun;
  send: Send;
  disabled: boolean;
  commandError: string | null;
  chooseChef: () => void;
  onNew: ((idea: string) => void) | null;
  onProviders: () => void;
}) {
  const gt = useGT();
  const [dialog, setDialog] = useState<"steer" | "cancel" | null>(null);
  const [expanded, setExpanded] = useState(false);
  const { busy, error, submit } = useSubmission();
  const close = () => setDialog(null);
  const live = isLive(run.status);
  const block = run.status === "blocked";
  const running = run.status === "running";
  const action = running ? "pause" : block ? "retry" : "resume";
  const replaced = new Set(run.tasks.map((task) => task.replaces));
  const tasks = run.tasks.filter((task) => !replaced.has(task.id) && task.status !== "cancelled");
  const completed = tasks.filter((task) => task.status === "completed").length;
  const latest = run.events.at(-1);
  const brief = Array.from(run.idea.split("\n", 1)[0] ?? "")
    .slice(0, 92)
    .join("")
    .trimEnd();
  const long = brief !== run.idea;
  return (
    <div className={styles.runHeader}>
      <div className={styles.sectionHeading}>
        <div className={styles.metadata}>
          <Status status={run.status} />
          {live && (
            <span>{gt`Tasks complete · ${{ completed }} / ${{ total: tasks.length }}`}</span>
          )}
        </div>
        <div className={styles.actions}>
          <KitchenButton onClick={chooseChef}>
            <ChefHatIcon aria-hidden="true" />
            <T>Chefs</T> ({run.agents.length})
          </KitchenButton>
          {live ? (
            <>
              <KitchenButton
                kind={running ? "secondary" : "primary"}
                disabled={busy || disabled}
                onClick={() => void submit(() => send({ action, objectiveId: run.id }))}
              >
                {running ? (
                  <>
                    <PauseIcon aria-hidden="true" />
                    <T>Pause</T>
                  </>
                ) : block ? (
                  <>
                    <RotateCcwIcon aria-hidden="true" />
                    <T>Retry</T>
                  </>
                ) : (
                  <>
                    <PlayIcon aria-hidden="true" />
                    <T>Resume</T>
                  </>
                )}
              </KitchenButton>
              <KitchenButton
                kind="secondary"
                disabled={busy || disabled}
                onClick={() => setDialog("steer")}
              >
                <CompassIcon aria-hidden="true" />
                <T>Steer</T>
              </KitchenButton>
              <KitchenButton disabled={busy || disabled} onClick={() => setDialog("cancel")}>
                <SquareIcon aria-hidden="true" />
                <T>Cancel</T>
              </KitchenButton>
            </>
          ) : (
            onNew && (
              <>
                {run.status !== "completed" && (
                  <KitchenButton
                    kind="secondary"
                    disabled={disabled}
                    onClick={() => onNew(run.idea)}
                  >
                    <RotateCcwIcon aria-hidden="true" />
                    <T>Reuse idea</T>
                  </KitchenButton>
                )}
                <KitchenButton kind="primary" disabled={disabled} onClick={() => onNew("")}>
                  <PlusIcon aria-hidden="true" />
                  <T>New idea</T>
                </KitchenButton>
              </>
            )
          )}
        </div>
      </div>
      <h1 dir="auto" className={styles.idea} data-collapsed={long && !expanded}>
        {long && !expanded ? brief + "…" : run.idea}
      </h1>
      {long && (
        <KitchenButton onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
          {expanded ? <T>Show less</T> : <T>Show full idea</T>}
        </KitchenButton>
      )}
      {run.blocker ? (
        <div className={styles.actions}>
          <Problem message={run.blocker} />
          {block && (
            <KitchenButton kind="secondary" onClick={onProviders}>
              <T>Manage providers</T>
            </KitchenButton>
          )}
        </div>
      ) : (
        latest &&
        live && (
          <p role="status" className={styles.hint}>
            {latest.detail}
          </p>
        )
      )}
      {dialog !== "cancel" && error !== commandError && <Problem message={error} />}
      {live && dialog === "steer" && (
        <Steer run={run} disabled={disabled} send={send} close={close} />
      )}
      {live && dialog === "cancel" && (
        <KitchenDialog title={gt`Cancel this idea?`} close={close}>
          <p>
            <T>Work will stop. You can still find this idea and its saved drafts in history.</T>
          </p>
          <Problem message={error} />
          <div className={styles.actions}>
            <KitchenButton kind="secondary" onClick={close} disabled={busy}>
              <T>Go back</T>
            </KitchenButton>
            <KitchenButton
              kind="danger"
              disabled={disabled || busy}
              onClick={() =>
                void submit(() => send({ action: "cancel", objectiveId: run.id }), close)
              }
            >
              <T>Cancel idea</T>
            </KitchenButton>
          </div>
        </KitchenDialog>
      )}
    </div>
  );
}
