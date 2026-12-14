import {
  DEFAULT_COOKHOUSE_POLICY,
  type CookhouseCandidate,
  type CookhousePolicy,
  type CookhouseResource,
  type CookhouseSnapshot,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { ArrowUpRightIcon, RotateCcwIcon } from "lucide-react";
import { useState, type FormEvent } from "react";

import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { KitchenButton, ModelChoice, Problem, useSubmission, type Send } from "./KitchenControls";
import { ModelPolicies } from "./ModelPolicies";
import { ConnectedDocuments, type BrowseDocuments } from "./ConnectedDocuments";
import styles from "./kitchen.module.css";

type LimitName = {
  [K in keyof CookhousePolicy]-?: CookhousePolicy[K] extends number ? K : never;
}[keyof CookhousePolicy];

function Limit({
  name,
  label,
  min,
  max,
  value,
}: {
  name: LimitName;
  label: string;
  min: number;
  max: number;
  value: number;
}) {
  return (
    <label className={styles.field}>
      {label}
      <Input
        nativeInput
        type="number"
        name={name}
        required
        min={min}
        max={max}
        defaultValue={value}
        size="lg"
      />
    </label>
  );
}

export function allowedModels(policy: CookhousePolicy, candidates: readonly CookhouseCandidate[]) {
  return policy.allowedProviders.length
    ? candidates.filter((candidate) => policy.allowedProviders.includes(candidate.instanceId))
    : candidates;
}

export function KitchenSettings({
  policy,
  snapshot,
  disabled,
  send,
  onSave,
  onProviders,
  onAdvanced,
  browseDocuments,
}: {
  policy: CookhousePolicy;
  snapshot: CookhouseSnapshot | null;
  disabled: boolean;
  send: Send;
  onSave: (policy: CookhousePolicy) => void;
  onProviders: () => void;
  onAdvanced: () => void;
  browseDocuments?: BrowseDocuments | undefined;
}) {
  const gt = useGT();
  const [preferred, setPreferred] = useState(policy.preferred);
  const [accounts, setAccounts] = useState(policy.allowedProviders);
  const [overrides, setOverrides] = useState(policy.overrides);
  const [fallback, setFallback] = useState(policy.allowFallback);
  const [research, setResearch] = useState(policy.research);
  const [resources, setResources] = useState<readonly CookhouseResource[]>(policy.resources ?? []);
  const [defaults, setDefaults] = useState(false);
  const { submit, busy, error } = useSubmission();
  const initial = defaults ? DEFAULT_COOKHOUSE_POLICY : policy;
  const choices = allowedModels(
    { ...policy, allowedProviders: accounts },
    snapshot?.providers ?? [],
  );
  const conflict =
    accounts.length > 0 &&
    ((preferred && !accounts.includes(preferred.instanceId)) ||
      overrides.some(({ selection }) => !accounts.includes(selection.instanceId)));

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || busy || conflict) return;
    const data = new FormData(event.currentTarget);
    const number = (name: LimitName) => Number(data.get(name));
    const next: CookhousePolicy = {
      ...policy,
      allowedProviders: accounts,
      overrides,
      preferred,
      research,
      ...((policy.resources || resources.length) && { resources }),
      allowFallback: fallback,
      minutes: number("minutes"),
      concurrency: number("concurrency"),
      maxAgents: number("maxAgents"),
      maxDepth: number("maxDepth"),
      maxCalls: number("maxCalls"),
      retries: number("retries"),
      maxTokens: initial.maxTokens,
      maxCostMicros: initial.maxCostMicros,
    };
    if (!snapshot) {
      onSave(next);
      return;
    }
    void submit(
      () => send({ action: "configure", policy: next }),
      () => onSave(next),
    );
  }

  return (
    <>
      <div className={styles.actions}>
        <KitchenButton kind="secondary" onClick={onProviders}>
          <T>Manage providers</T>
          <ArrowUpRightIcon aria-hidden="true" />
        </KitchenButton>
        <KitchenButton onClick={onAdvanced}>
          <T>Advanced workspace</T>
          <ArrowUpRightIcon aria-hidden="true" />
        </KitchenButton>
      </div>
      <form className={styles.stack} onSubmit={save}>
        <p className={styles.hint}>
          <T>
            These settings apply to the next idea. Work already underway keeps its original limits.
          </T>
        </p>
        <fieldset className={styles.stack} disabled={disabled || busy} key={String(defaults)}>
          <ModelChoice
            label={gt`Preferred model`}
            value={preferred}
            choices={choices}
            onChange={setPreferred}
            disabled={disabled || busy || (!choices.length && !preferred)}
          />
          {!snapshot ? (
            <p className={styles.hint}>
              <T>You can choose individual models once this kitchen has a project.</T>
            </p>
          ) : !choices.some((choice) => choice.available) ? (
            <p className={styles.hint}>
              <T>No models are available. Connect a provider to get started.</T>
            </p>
          ) : null}
          <label className={styles.toggle}>
            <Checkbox
              checked={fallback}
              onCheckedChange={setFallback}
              disabled={disabled || busy}
            />
            <T>Allow another model if needed</T>
          </label>
          <label className={styles.toggle}>
            <Checkbox
              checked={research}
              onCheckedChange={setResearch}
              disabled={disabled || busy}
            />
            <T>Allow web research</T>
          </label>
          {snapshot && (browseDocuments || resources.length > 0) && (
            <ConnectedDocuments
              key={snapshot.projectId}
              browse={browseDocuments}
              selected={resources}
              onChange={setResources}
            />
          )}
          <div className={styles.limits}>
            <Limit
              name="minutes"
              label={gt`Time limit (minutes)`}
              min={1}
              max={240}
              value={initial.minutes}
            />
            <Limit
              name="maxCalls"
              label={gt`Model calls`}
              min={2}
              max={160}
              value={initial.maxCalls}
            />
          </div>
          <p className={styles.hint}>
            <T>
              Subscription models can limit time and calls. They can’t guarantee a price or token
              cap.
            </T>
          </p>
          {(initial.maxTokens !== null || initial.maxCostMicros !== null) && (
            <Problem
              message={gt`The current price or token cap will block work. Restore defaults to remove it.`}
            />
          )}
          {snapshot && (
            <ModelPolicies
              accounts={accounts}
              setAccounts={setAccounts}
              overrides={overrides}
              setOverrides={setOverrides}
              candidates={snapshot.providers}
              choices={choices}
              disabled={disabled || busy}
            />
          )}
          {conflict && (
            <Problem
              message={gt`A model uses an excluded account. Include that account or change the selection to Automatic.`}
            />
          )}
          <details className={styles.disclosure}>
            <summary>
              <T>Team size and retries</T>
            </summary>
            <p className={styles.hint}>
              <T>Allow at least two chefs and two calls so a second chef can review the work.</T>
            </p>
            <div className={styles.limits}>
              <Limit
                name="maxAgents"
                label={gt`Total chefs`}
                min={2}
                max={48}
                value={initial.maxAgents}
              />
              <Limit
                name="concurrency"
                label={gt`Parallel calls`}
                min={1}
                max={8}
                value={initial.concurrency}
              />
              <Limit
                name="maxDepth"
                label={gt`Delegation depth`}
                min={1}
                max={6}
                value={initial.maxDepth}
              />
              <Limit
                name="retries"
                label={gt`Retries per task`}
                min={0}
                max={4}
                value={initial.retries}
              />
            </div>
          </details>
        </fieldset>
        <Problem message={error} />
        <div className={styles.actions}>
          <KitchenButton
            type="submit"
            kind="primary"
            disabled={disabled || busy || Boolean(conflict)}
          >
            {busy ? <T>Saving…</T> : <T>Save settings</T>}
          </KitchenButton>
          <KitchenButton
            disabled={disabled || busy}
            onClick={(event) => {
              event.currentTarget.closest("form")?.reset();
              setDefaults(true);
              setPreferred(null);
              setAccounts([]);
              setOverrides([]);
              setFallback(DEFAULT_COOKHOUSE_POLICY.allowFallback);
              setResearch(DEFAULT_COOKHOUSE_POLICY.research);
              setResources([]);
            }}
          >
            <RotateCcwIcon aria-hidden="true" />
            <T>Restore defaults</T>
          </KitchenButton>
        </div>
      </form>
    </>
  );
}
