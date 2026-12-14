import type { CookhouseCandidate, CookhouseModel } from "@t3tools/contracts";
import {
  agentFor,
  block,
  children,
  event,
  failRun,
  resolved,
  settled,
  taskFor,
  type Profile,
  type Run,
  type Task,
} from "./domain.ts";
import { allowance, chooseModel } from "./routing.ts";
import { requireCondition } from "./safety.ts";
import { assistanceOffers, awaitingHelp, helpBudget, type Roster } from "./assistance.ts";

export interface Claim {
  objectiveId: string;
  taskId: string;
  attemptId: string;
  selection: CookhouseModel;
  deadline: number;
}

export function validateGraph(run: Run) {
  const done = new Set<string>();
  const visiting = new Set<string>();
  function visit(task: Task) {
    if (done.has(task.id)) return;
    requireCondition(!visiting.has(task.id), "A dependency would make this team wait on itself.");
    visiting.add(task.id);
    for (const id of task.dependencies) {
      const dep = run.tasks.find((other) => other.id === id);
      requireCondition(dep, "A prerequisite is missing. Use the exact sibling key or task id.");
      visit(dep);
    }
    // Manager joins are implicit edges. A child can never depend on its own manager.
    for (const child of children(run, task)) visit(child);
    done.add(task.id);
    visiting.delete(task.id);
  }
  for (const task of run.tasks) visit(task);
}

function dependencies(run: Run, task: Task) {
  return run.tasks.filter((other) => task.dependencies.includes(other.id));
}

export function wake(run: Run, at: number) {
  if (run.status !== "running") return;
  // Propagate failures across a dependency chain in either insertion order.
  for (let pass = 0; pass < run.tasks.length; pass++) {
    let changed = false;
    for (const task of run.tasks.toReversed()) {
      if (
        task.status === "queued" &&
        dependencies(run, task).some((pre) => settled(pre) && !resolved(run, pre))
      ) {
        task.status = "blocked";
        task.endedAt = at;
        task.feedback = "A required assignment did not finish. Reassign the prerequisite.";
        event(run, at, task, "blocked", task.feedback);
        changed = true;
      }
      if (
        task.status === "waiting" &&
        children(run, task).every(settled) &&
        !awaitingHelp(run, task)
      ) {
        const issues = children(run, task).filter(
          (child) => child.kind !== "review" && !resolved(run, child),
        );
        task.status = "queued";
        if (issues.length)
          task.feedback = `Resolve missing handoffs before delivery. Replace failed tasks by id: ${issues.map((item) => item.id).join(", ")}.`;
        event(
          run,
          at,
          task,
          "dependency",
          issues.length ? "The team needs a revised plan." : "Handoffs are ready to integrate.",
        );
        changed = true;
      }
    }
    if (!changed) break;
  }
}

export function validClaim(run: Run, claim: Claim) {
  if (run.id !== claim.objectiveId || run.status !== "running") return;
  const task = run.tasks.find((item) => item.id === claim.taskId);
  const attempt = task?.attempts.at(-1);
  if (task?.status === "running" && attempt?.id === claim.attemptId && attempt.endedAt === null)
    return { task, attempt };
  return;
}

export function stopAssignment(run: Run, task: Task, at: number, reason: string) {
  task.status = "failed";
  task.endedAt = at;
  task.feedback = reason;
  event(run, at, task, "failed", reason);
  if (task.kind === "coordinate" || task.kind === "review") {
    failRun(run, at, reason);
    return;
  }
  if (task.kind === "assist") {
    wake(run, at);
    return;
  }
  const parent = agentFor(run, task).parentId;
  if (parent) {
    run.messages.push({
      id: `m${run.messages.length + 1}`,
      kind: "blocker",
      taskId: task.id,
      from: task.owner,
      to: parent,
      at,
      text: reason,
    });
  }
  wake(run, at);
}

export function reject(
  run: Run,
  claim: Claim,
  at: number,
  message: string,
  kind: "error" | "rejected",
) {
  const current = validClaim(run, claim);
  if (!current) return;
  const { attempt, task } = current;
  attempt.endedAt = at;
  attempt.outcome = kind;
  attempt.detail = message.slice(0, 600);
  task.failures++;
  const repeated = task.attempts
    .slice(0, -1)
    .some((other) => other.outcome === kind && other.detail === attempt.detail);
  if (task.kind === "assist" || task.failures > agentFor(run, task).limits.retries || repeated) {
    stopAssignment(run, task, at, attempt.detail);
    return;
  }
  task.feedback = `Change approach after this failure: ${attempt.detail}`;
  task.status = "queued";
  event(run, at, task, "retry", task.feedback);
}

export function claimReady(
  run: Run,
  profile: Profile,
  candidates: readonly CookhouseCandidate[],
  at: number,
  capacity: number,
  roster?: Roster | null,
) {
  const claims: Claim[] = [];
  if (run.status === "blocked" && run.waitingForProvider) {
    const pending = run.tasks.find((task) => task.id === run.waitingForProvider);
    if (!pending || !chooseModel(run, profile, pending, candidates)) return claims;
    delete run.waitingForProvider;
    run.status = "running";
    run.blocker = "";
    event(
      run,
      at,
      pending,
      "resumed",
      "A matching subscription is available. Continuing from the last handoff.",
    );
  }
  if (run.status !== "running") return claims;
  const root = run.agents[0]!;
  if (root.limits.deadline <= at) {
    failRun(run, at, "The time limit was reached. Saved drafts are available.");
    return claims;
  }
  if (run.policy.maxTokens !== null || run.policy.maxCostMicros !== null) {
    // Post-hoc usage is not an enforceable reservation. Do not overrun a requested ceiling.
    block(
      run,
      at,
      "The connected subscription runners can’t guarantee a per-call token or price ceiling. No model call was started.",
    );
    return claims;
  }
  wake(run, at);
  const ready = run.tasks
    .filter(
      (task) =>
        task.status === "queued" &&
        !awaitingHelp(run, task) &&
        dependencies(run, task).every((pre) => resolved(run, pre)),
    )
    .sort((left, right) => right.priority - left.priority || left.createdAt - right.createdAt);
  function* pending() {
    yield* ready;
    if (roster !== null && claims.length < capacity && run.status === "running")
      yield* assistanceOffers(run, at, roster);
  }
  for (const task of pending()) {
    if (claims.length >= capacity || run.status !== "running") break;
    const agent = agentFor(run, task);
    const target = task.assists && run.tasks.find((other) => other.id === task.assists);
    const room = target ? helpBudget(run, agent, target) : allowance(run, agent);
    if (room.slots <= 0) continue;
    if (room.calls <= 0 || room.deadline <= at) {
      if (task.kind === "assist") {
        if (run.tasks.includes(task)) stopAssignment(run, task, at, "No spare capacity for help.");
        continue;
      }
      if (allowance(run, root).calls <= 0) {
        if (!run.tasks.some((item) => item.status === "running"))
          failRun(run, at, "The model call limit was reached. Saved work has been kept.");
        break;
      }
      stopAssignment(run, task, at, "This team reached its allocation.");
      continue;
    }
    const model = chooseModel(run, profile, task, candidates);
    if (!model) {
      if (task.kind === "assist") {
        if (run.tasks.includes(task)) stopAssignment(run, task, at, "No eligible model for help.");
        continue;
      }
      const reason = candidates.find((item) => item.reason)?.reason;
      const message =
        agent.override || run.policy.preferred || run.policy.allowedProviders.length
          ? "No available subscription model matches this assignment’s settings. Check the selected providers."
          : (reason ?? "Connect a supported subscription in Providers to continue this objective.");
      // Keep other runnable branches working if just one specialist lost access. During
      // account discovery after startup, an empty provider list is not a failed handoff.
      if (
        task.kind === "work" &&
        (run.tasks.some((other) => other.status === "running") ||
          ready.some(
            (other) => other.id !== task.id && chooseModel(run, profile, other, candidates),
          ))
      ) {
        task.status = "blocked";
        task.feedback = message;
        task.endedAt = at;
        event(run, at, task, "blocked", message);
        wake(run, at);
        continue;
      }
      block(run, at, message);
      run.waitingForProvider = task.id;
      return [];
    }
    const selection = { instanceId: model.instanceId, model: model.model };
    if (target && !run.tasks.includes(task)) {
      run.tasks.push(task);
      event(
        run,
        at,
        task,
        "assisting",
        `${agent.role} moved to help ${agentFor(run, target).role}.`,
      );
    }
    const id = `${run.id}:${task.id}:${task.attempts.length + 1}`;
    task.attempts.push({
      id,
      selection,
      provider: model.provider,
      startedAt: at,
      endedAt: null,
      tokens: null,
      costMicros: null,
      outcome: "running",
      detail: "",
    });
    task.status = "running";
    event(run, at, task, "started", `${agent.role} started with ${model.label}.`);
    claims.push({
      objectiveId: run.id,
      taskId: task.id,
      attemptId: id,
      selection,
      deadline: task.kind === "assist" ? Math.min(room.deadline, at + 90_000) : room.deadline,
    });
  }
  if (
    run.status === "running" &&
    !run.tasks.some((item) => item.status === "running" || item.status === "queued")
  ) {
    const rootTask = taskFor(run, root.id);
    block(run, at, rootTask.feedback || "No assignment can proceed from the saved handoffs.");
  }
  return run.status === "running" ? claims : [];
}
