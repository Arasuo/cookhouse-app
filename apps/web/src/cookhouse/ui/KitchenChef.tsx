import type {
  CookhouseAgent,
  CookhouseCandidate,
  CookhouseRun,
  CookhouseTask,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import {
  KitchenButton,
  ModelChoice,
  Problem,
  Stamp,
  Status,
  type Send,
  useSubmission,
} from "./KitchenControls";
import { allowedModels } from "./KitchenSettings";
import { Strings } from "./RunResults";
import { chefStatus, isLive } from "./kitchen.logic";
import styles from "./kitchen.module.css";

function AssignModel({
  agent,
  choices,
  disabled,
  send,
  runId,
}: {
  agent: CookhouseAgent;
  choices: readonly CookhouseCandidate[];
  disabled: boolean;
  send: Send;
  runId: string;
}) {
  const gt = useGT();
  const [selection, setSelection] = useState(agent.override);
  const { busy, error, submit } = useSubmission();
  const changed =
    selection?.model !== agent.override?.model ||
    selection?.instanceId !== agent.override?.instanceId;
  return (
    <div className={styles.stack}>
      <ModelChoice
        label={gt`Model for the next call`}
        value={selection}
        choices={choices}
        onChange={setSelection}
        disabled={disabled || busy}
      />
      {changed && (
        <KitchenButton
          kind="secondary"
          disabled={busy || disabled}
          onClick={() =>
            void submit(() =>
              send({ action: "assign", objectiveId: runId, agentId: agent.id, selection }),
            )
          }
        >
          {busy ? <T>Saving…</T> : <T>Apply model</T>}
        </KitchenButton>
      )}
      <Problem message={error} />
    </div>
  );
}

function Calls({ task }: { task: CookhouseTask }) {
  const gt = useGT();
  const outcomes = {
    accepted: gt`Accepted`,
    rejected: gt`Rejected`,
    error: gt`Error`,
    interrupted: gt`Interrupted`,
    running: gt`Working`,
  };
  return (
    <details className={styles.disclosure}>
      <summary>
        <T>Model calls</T> ({task.attempts.length})
      </summary>
      {task.attempts.toReversed().map((attempt) => (
        <div className={styles.note} key={attempt.id}>
          <div className={styles.metadata}>
            <strong>{outcomes[attempt.outcome]}</strong>
            <Stamp at={attempt.startedAt} short />
            {attempt.tokens !== null && (
              <span>{gt`Tokens used · ${{ count: attempt.tokens }}`}</span>
            )}
          </div>
          <p>
            {attempt.provider} · {attempt.selection.model}
          </p>
          {attempt.detail && <p className={styles.hint}>{attempt.detail}</p>}
        </div>
      ))}
    </details>
  );
}

export function KitchenChef({
  run,
  selectedId,
  onSelect,
  candidates,
  disabled,
  send,
}: {
  run: CookhouseRun | null;
  selectedId: string;
  onSelect: (id: string) => void;
  candidates: readonly CookhouseCandidate[];
  disabled: boolean;
  send: Send;
}) {
  const gt = useGT();
  const agent = run?.agents.find((chef) => chef.id === selectedId);
  const assignments = run?.tasks.filter((item) => item.owner === selectedId) ?? [];
  const task = assignments.at(-1);
  if (!run || !agent || !task) {
    return (
      <>
        <Status status="idle" />
        <p>
          <T>
            Tell me what you’d like to make. I’ll plan the work, bring in specialists when needed
            and get a second chef to check the result.
          </T>
        </p>
      </>
    );
  }
  const canAssign = isLive(run.status) && (task.status === "blocked" || task.endedAt === null);
  const parent = run.agents.find((chef) => chef.id === agent.parentId);
  const target = task.assists && run.tasks.find((item) => item.id === task.assists);
  const recipient = target && run.agents.find((person) => person.id === target.owner);
  const latest = task.attempts.at(-1);
  const dependencies = run.tasks.filter((item) => task.dependencies.includes(item.id));

  return (
    <>
      <label className={styles.field}>
        <T>Chef</T>
        <select value={selectedId} onChange={(event) => onSelect(event.currentTarget.value)}>
          {run.agents.map((person, index) => (
            <option key={person.id} value={person.id}>
              {index + 1} · {person.role}
            </option>
          ))}
        </select>
      </label>
      <div className={styles.metadata}>
        <Status status={chefStatus(run.status, task)} />
        {recipient && !task.endedAt ? (
          <strong>{gt`Helping ${{ role: recipient.role }}`}</strong>
        ) : (
          parent && <span>{gt`Reports to ${{ role: parent.role }}`}</span>
        )}
        {latest && (
          <span>
            {latest.provider} · {latest.selection.model}
          </span>
        )}
      </div>
      <p className="whitespace-pre-wrap" dir="auto">
        {task.goal}
      </p>
      {task.summary && (
        <div className={styles.note}>
          <strong>{task.verified ? <T>Verified work</T> : <T>Progress</T>}</strong>
          <p className="whitespace-pre-wrap" dir="auto">
            {task.summary}
          </p>
        </div>
      )}
      {task.feedback && !task.verified && <p className={styles.hint}>{task.feedback}</p>}
      {canAssign && (
        <AssignModel
          key={agent.id}
          agent={agent}
          choices={allowedModels(run.policy, candidates)}
          disabled={disabled}
          send={send}
          runId={run.id}
        />
      )}
      {task.criteria.length > 0 && (
        <details className={styles.disclosure}>
          <summary>
            <T>Success criteria</T>
          </summary>
          <Strings values={task.criteria} />
        </details>
      )}
      {dependencies.length > 0 && (
        <details className={styles.disclosure}>
          <summary>
            <T>Dependencies</T>
          </summary>
          {dependencies.map((dependency) => (
            <KitchenButton
              key={dependency.id}
              kind="row"
              onClick={() => onSelect(dependency.owner)}
            >
              <Status status={dependency.status} />
              <span className="line-clamp-2">{dependency.goal}</span>
            </KitchenButton>
          ))}
        </details>
      )}
      {latest && <Calls task={task} />}
      {assignments.length > 1 && (
        <details className={styles.disclosure}>
          <summary>
            <T>Previous assignments</T> ({assignments.length - 1})
          </summary>
          {assignments
            .slice(0, -1)
            .toReversed()
            .map((prior) => (
              <div key={prior.id} className={styles.note}>
                <strong dir="auto">{prior.goal}</strong>
                <p className="whitespace-pre-wrap" dir="auto">
                  {prior.summary || prior.feedback}
                </p>
                <Calls task={prior} />
              </div>
            ))}
        </details>
      )}
    </>
  );
}
