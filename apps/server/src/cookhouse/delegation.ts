import { canonicalJsonDigest } from "@t3tools/contracts";
import {
  type Agent,
  type Run,
  type Task,
  agentFor,
  ancestry,
  branch,
  children,
  event,
  makeTask,
  settled,
  taskFor,
} from "./domain.ts";
import type { Assignment } from "./protocol.ts";
import { allowance } from "./routing.ts";
import { validateGraph } from "./scheduler.ts";
import { cleanText, requireCondition } from "./safety.ts";

function newAgent(
  run: Run,
  parent: Agent,
  role: string,
  at: number,
  limits: Agent["limits"],
): Agent {
  return {
    id: `${run.id}-${run.agents.length + 1}`,
    parentId: parent.id,
    depth: parent.depth + 1,
    role,
    createdAt: at,
    override: null,
    limits,
    permissions: [],
  };
}

function normalized(value: string) {
  return value
    .toLocaleLowerCase("en")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

// Some subscription profiles append a requested provider/model to the job title. Routing
// belongs to the server. Keep the occupation distinct from the account that actually ran it.
function assignmentRole(value: string) {
  const label = cleanText(value, 260).replace(
    /(?:\s+[—–|-]\s+|\s*[([])(?:[\w.-]+\s*\/\s*[\w.-]+|(?:model|provider|instance)\s*[:=].+)\s*[)\]]?$/i,
    "",
  );
  return cleanText(label, 100);
}

export function recruit(run: Run, manager: Task, assignments: readonly Assignment[], at: number) {
  const parent = agentFor(run, manager);
  const budget = allowance(run, parent);
  requireCondition(
    parent.permissions.includes("delegate") && budget.depth > 0,
    "No delegation authority remains. Finish the assignment independently.",
  );
  const reserve = Number(!run.tasks.some((task) => task.kind === "review"));
  requireCondition(
    assignments.length > 0 && assignments.length <= Math.min(8, budget.agents - reserve),
    "Choose fewer specialists. Leave room for independent verification.",
  );
  const remainingCalls = budget.calls - 1 - reserve;
  requireCondition(remainingCalls >= assignments.length, "Leave calls for integration and review.");
  const keys = new Map<string, string>();
  const goals = new Set(
    ancestry(run, parent).map((member) => normalized(taskFor(run, member.id).goal)),
  );
  for (const [index, assignment] of assignments.entries()) {
    const key = cleanText(assignment.key, 60);
    requireCondition(
      !keys.has(key) && !run.tasks.some((task) => task.id === key),
      "Each assignment needs a unique local key.",
    );
    keys.set(key, `t${run.tasks.length + index + 1}`);
    const goal = normalized(assignment.goal);
    requireCondition(
      goal && !goals.has(goal),
      "Split work into distinct outcomes. Do not delegate the same goal recursively.",
    );
    goals.add(goal);
    if (!assignment.replaces)
      requireCondition(
        !run.tasks.some((task) => normalized(task.goal) === goal),
        "Do not repeat an existing assignment.",
      );
  }
  const leads = assignments.filter((assignment) => assignment.canDelegate).length;
  const spare = budget.agents - reserve - assignments.length;
  const totalWeight = assignments.length + leads;
  const owned = new Set(
    branch(run, parent)
      .filter((task) => task.status === "completed")
      .map((task) => task.id),
  );
  const handoffs = run.artifacts.filter(
    (file) =>
      owned.has(file.taskId) &&
      !run.artifacts.some((other) => other.path === file.path && other.version > file.version),
  );
  for (const description of assignments) {
    const depth = description.canDelegate ? budget.depth - 1 : 0;
    const expandable = depth > 0 && spare > 0;
    const agent = newAgent(run, parent, assignmentRole(description.role), at, {
      calls: Math.max(
        1,
        Math.min(
          remainingCalls,
          Math.floor(
            ((remainingCalls - assignments.length) * (description.canDelegate ? 2 : 1)) /
              totalWeight,
          ) + 1,
        ),
      ),
      agents: 1 + (expandable ? Math.floor(spare / leads) : 0),
      depth,
      concurrency: expandable ? parent.limits.concurrency : 1,
      retries: parent.limits.retries,
      deadline: budget.deadline,
    });
    agent.chefKey = canonicalJsonDigest(["chef", agent.id]);
    agent.permissions = parent.permissions.filter(
      (permission) =>
        permission !== "review" &&
        (permission !== "delegate" || agent.limits.agents > 1) &&
        (permission !== "research" || description.needsResearch),
    );
    requireCondition(
      !description.needsResearch || agent.permissions.includes("research"),
      "Research is unavailable to this branch. Use an authorized alternative.",
    );
    const task = makeTask(
      agent,
      keys.get(description.key.trim())!,
      "work",
      cleanText(description.goal, 3500),
      at,
    );
    task.criteria = description.criteria.slice(0, 8).map((item) => cleanText(item, 500));
    task.outputs = description.outputs.slice(0, 8).map((item) => cleanText(item, 350));
    requireCondition(
      task.criteria.length > 0 && task.outputs.length > 0,
      "Define testable acceptance criteria and an outcome for every assignment.",
    );
    task.category = cleanText(description.skill, 80).toLowerCase();
    task.priority = Math.max(1, Math.min(10, description.priority));
    requireCondition(
      description.dependsOn.length <= 12,
      "Use at most twelve prerequisites per task.",
    );
    task.dependencies = [
      ...new Set(
        description.dependsOn.map((dep) => {
          if (keys.has(dep)) return keys.get(dep)!;
          requireCondition(
            run.tasks.some((existing) => existing.id === dep && existing.status === "completed"),
            "Dependencies must be sibling keys or completed task identifiers.",
          );
          return dep;
        }),
      ),
    ];
    // A manager can appoint a new editor for a finished handoff it owns. Naming a file
    // in the goal grants reading. Only an explicit output path grants revision of that
    // exact version. The previous content is immutable even after a successful correction.
    for (const file of handoffs) {
      const edit = task.outputs.includes(file.path);
      if (!edit && !task.goal.includes(file.path) && !task.goal.includes(file.id)) continue;
      if (!task.dependencies.includes(file.taskId)) task.dependencies.push(file.taskId);
      if (!edit) continue;
      requireCondition(
        !run.tasks.some((active) => !settled(active) && active.revisionOf?.includes(file.id)),
        "A file already has an editor. Assign only one editor per version.",
      );
      (task.revisionOf ??= []).push(file.id);
    }
    if (description.replaces) {
      const prior = children(run, manager).find((child) => child.id === description.replaces);
      requireCondition(
        prior &&
          prior.kind === "work" &&
          (prior.status === "failed" || prior.status === "blocked") &&
          !run.tasks.some((other) => other.replaces === prior.id),
        "Only an unresolved direct report may be reassigned.",
      );
      task.replaces = prior.id;
      for (const dependent of run.tasks) {
        if (dependent.status !== "blocked" || !dependent.dependencies.includes(prior.id)) continue;
        dependent.dependencies = dependent.dependencies.map((id) =>
          id === prior.id ? task.id : id,
        );
        dependent.status = "queued";
        dependent.feedback = "";
        dependent.endedAt = null;
        event(
          run,
          at,
          dependent,
          "dependency",
          "Reconnected a waiting assignment to its replacement.",
        );
      }
    }
    run.agents.push(agent);
    run.tasks.push(task);
    if (agent.depth === 1) event(run, at, task, "department", agent.role);
    event(
      run,
      at,
      task,
      task.replaces ? "reassigned" : "recruited",
      `${parent.role} assigned ${agent.role}.`,
    );
    run.messages.push({
      id: `m${run.messages.length + 1}`,
      taskId: task.id,
      from: parent.id,
      to: agent.id,
      at,
      kind: "assignment",
      text: task.goal,
    });
  }
  validateGraph(run);
  manager.status = "waiting";
  event(run, at, manager, "waiting", `Waiting for ${assignments.length} assignment(s).`);
}

export function requestReview(run: Run, root: Task, at: number) {
  const parent = agentFor(run, root);
  const budget = allowance(run, parent);
  const previous = run.tasks.findLast((task) => task.kind === "review");
  requireCondition(
    parent.permissions.includes("review") && budget.depth > 0 && budget.calls > 0,
    "The objective needs an independent check, but its depth or model-call budget is exhausted.",
  );
  const reviewer = previous
    ? agentFor(run, previous)
    : newAgent(run, parent, "Independent reviewer", at, {
        agents: 1,
        depth: 0,
        calls: parent.limits.calls,
        concurrency: 1,
        retries: parent.limits.retries,
        deadline: budget.deadline,
      });
  const task =
    previous ??
    makeTask(
      reviewer,
      `t${run.tasks.length + 1}`,
      "review",
      "Check the integrated delivery against every acceptance criterion.",
      at,
    );
  if (!previous) {
    requireCondition(
      budget.agents > 0 && parent.permissions.includes("delegate"),
      "An independent review needs one additional agent.",
    );
    reviewer.permissions = ["review"];
    run.agents.push(reviewer);
    run.tasks.push(task);
    event(run, at, task, "recruited", "An independent reviewer is checking the delivery.");
  }
  task.status = "queued";
  task.endedAt = null;
  task.priority = 10;
  task.verified = false;
  task.criteria = [...root.criteria];
  task.outputs = ["A verdict with concrete evidence for every criterion."];
  task.feedback = "";
  task.summary = "";
  root.status = "waiting";
  run.messages.push({
    id: `m${run.messages.length + 1}`,
    from: parent.id,
    to: reviewer.id,
    at,
    kind: "review",
    taskId: root.id,
    text: root.summary,
  });
  event(run, at, root, "waiting", "Waiting for independent verification.");
}
