import type { CookhouseCandidate, CookhouseModel } from "@t3tools/contracts";
import { SUBSCRIPTION_MODEL_UNAVAILABLE } from "../textGeneration/subscription.ts";
import {
  type Agent,
  type Profile,
  type Run,
  type Task,
  agentFor,
  ancestry,
  branch,
} from "./domain.ts";

const matches = (candidate: CookhouseModel, target: CookhouseModel | null | undefined) =>
  candidate.instanceId === target?.instanceId && candidate.model === target.model;

export function allowance(run: Run, agent: Agent) {
  const chain = ancestry(run, agent);
  const limits = chain.map((manager) => {
    const owned = branch(run, manager);
    const tasks = owned.concat(
      run.tasks.filter(
        (task) =>
          task.assists &&
          !owned.includes(task) &&
          owned.some((other) => other.id === task.assists && other.owner !== manager.id),
      ),
    );
    return {
      agents: manager.limits.agents - new Set(owned.map((task) => task.owner)).size,
      calls: manager.limits.calls - tasks.reduce((total, task) => total + task.attempts.length, 0),
      slots: manager.limits.concurrency - tasks.filter((task) => task.status === "running").length,
      deadline: manager.limits.deadline,
      depth: manager.limits.depth - (agent.depth - manager.depth),
    };
  });
  return {
    agents: Math.min(...limits.map((limit) => limit.agents)),
    calls: Math.min(...limits.map((limit) => limit.calls)),
    slots: Math.min(...limits.map((limit) => limit.slots)),
    deadline: Math.min(...limits.map((limit) => limit.deadline)),
    depth: Math.min(...limits.map((limit) => limit.depth)),
  };
}

export function chooseModel(
  run: Run,
  profile: Profile,
  task: Task,
  candidates: readonly CookhouseCandidate[],
) {
  const agent = agentFor(run, task);
  const { policy } = run;
  const override =
    agent.override ??
    policy.overrides.find((entry) => entry.role.toLowerCase() === agent.role.toLowerCase())
      ?.selection ??
    policy.overrides.find((entry) => entry.role === task.kind)?.selection;
  const previous = task.attempts.at(-1);
  const retry = previous?.outcome === "error" || previous?.outcome === "rejected";
  // A discovery listing is weaker evidence than an explicit account-level refusal. Keep the
  // exclusion in the run ledger, including across restarts, and reconsider on a fresh objective.
  const unavailable = run.tasks
    .flatMap((item) => item.attempts)
    .filter((item) => item.outcome === "error" && item.detail === SUBSCRIPTION_MODEL_UNAVAILABLE);
  const eligible = candidates.filter(
    (candidate) =>
      candidate.available &&
      !unavailable.some((item) => matches(candidate, item.selection)) &&
      (policy.allowedProviders.length === 0 ||
        policy.allowedProviders.includes(candidate.instanceId)) &&
      (!override || matches(candidate, override)) &&
      (policy.allowFallback ||
        override ||
        !policy.preferred ||
        matches(candidate, policy.preferred)) &&
      (policy.allowFallback || override || !previous || matches(candidate, previous.selection)),
  );
  if (eligible.length === 0) return null;
  const min = Math.min(...eligible.map((candidate) => candidate.rank));
  const max = Math.max(...eligible.map((candidate) => candidate.rank));
  const coordinatorModel = run.tasks[0]?.attempts.at(-1)?.selection;
  const complex =
    task.kind === "coordinate" ||
    task.kind === "review" ||
    task.goal.length > 500 ||
    task.criteria.length > 3 ||
    task.outputs.length > 2 ||
    /reason|architecture|design|security|review|analysis/i.test(task.category);
  const score = (candidate: CookhouseCandidate) => {
    const evidence = profile.performance.find(
      (record) => matches(candidate, record) && record.category === task.category,
    );
    const strength = (candidate.rank - min) / Math.max(1, max - min);
    let result = complex ? strength * 35 : 14 - 25 * Math.abs(strength - 0.48);
    if (candidate.isDefault) result += 3;
    if (
      candidate.contextWindow &&
      candidate.contextWindow < (task.kind === "review" ? 32_000 : 8_000)
    )
      result -= 15;
    if (matches(candidate, policy.preferred)) result += 40;
    if (task.kind === "review" && candidate.instanceId !== coordinatorModel?.instanceId)
      result += 40;
    if (
      task.kind === "work" &&
      run.tasks.some(
        (other) =>
          other.status === "running" &&
          other.attempts.at(-1)?.selection.instanceId === candidate.instanceId,
      )
    )
      result -= 12;
    if (retry && matches(candidate, previous.selection)) result -= 120;
    if (retry && candidate.instanceId === previous.selection.instanceId) result -= 16;
    if (evidence && evidence.successes + evidence.failures >= 3) {
      const samples = evidence.successes + evidence.failures;
      result += 30 * (evidence.successes / samples - 0.5);
      result -= Math.min(8, evidence.durationMs / samples / 30_000);
      if (evidence.costMicros !== null)
        result -= Math.min(10, evidence.costMicros / samples / 100_000);
      if (evidence.tokens !== null) result -= Math.min(5, evidence.tokens / samples / 30_000);
    }
    return result;
  };
  return (
    eligible.toSorted(
      (left, right) => score(right) - score(left) || left.label.localeCompare(right.label),
    )[0] ?? null
  );
}

export function learn(profile: Profile, run: Run) {
  for (const task of run.tasks) {
    for (const attempt of task.attempts) {
      if (attempt.outcome === "interrupted" || attempt.endedAt === null) continue;
      const success = attempt.outcome === "accepted" && task.verified && run.status === "completed";
      const failure = attempt.outcome === "rejected" || attempt.outcome === "error";
      if (!success && !failure) continue;
      const record = profile.performance.find(
        (entry) => matches(entry, attempt.selection) && entry.category === task.category,
      ) ?? {
        ...attempt.selection,
        category: task.category,
        successes: 0,
        failures: 0,
        durationMs: 0,
        tokens: 0,
        costMicros: 0,
        recovered: 0,
        delegated: 0,
      };
      if (!profile.performance.includes(record)) profile.performance.push(record);
      if (success) record.successes += 1;
      if (failure) record.failures += 1;
      if (success && task.failures > 0) record.recovered += 1;
      if (success && run.agents.some((person) => person.parentId === task.owner))
        record.delegated += 1;
      record.durationMs += Math.max(0, attempt.endedAt - attempt.startedAt);
      record.tokens =
        attempt.tokens === null || record.tokens === null ? null : record.tokens + attempt.tokens;
      record.costMicros =
        attempt.costMicros === null || record.costMicros === null
          ? null
          : record.costMicros + attempt.costMicros;
    }
  }
}
