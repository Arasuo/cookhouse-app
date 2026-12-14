import {
  type CookhouseAgent,
  type CookhouseCommand,
  type CookhouseEvent,
  type CookhouseMemory,
  type CookhousePolicy,
  type CookhouseProfile,
  type CookhouseRun,
  type CookhouseTask,
  COOKHOUSE_REFERENCE_FILE_LIMIT,
  COOKHOUSE_REFERENCE_BYTE_LIMIT,
  DEFAULT_COOKHOUSE_POLICY,
  type ProjectId,
  canonicalJsonDigest,
} from "@t3tools/contracts";
import { cleanText, requireCondition, requireSafe } from "./safety.ts";

// Only a transaction's private copy is writable. Snapshots sent to a worker can never commit themselves.
export type Draft<T> = T extends string | number | boolean | null | undefined
  ? T
  : T extends readonly (infer V)[]
    ? Draft<V>[]
    : { -readonly [K in keyof T]: Draft<T[K]> };
export type Run = Draft<CookhouseRun>;
export type Task = Draft<CookhouseTask>;
export type Agent = Draft<CookhouseAgent>;
export type Profile = Draft<CookhouseProfile>;
export type Content = { id: string; body: string };
export interface Board {
  profile: Profile;
  run: Run | null;
  revision: number;
}
export function copy<T>(item: T) {
  return structuredClone(item) as Draft<T>;
}

export function emptyBoard(projectId: ProjectId): Board {
  return {
    revision: 0,
    profile: {
      coordinatorId: `head-${canonicalJsonDigest(projectId)}`,
      policy: copy(DEFAULT_COOKHOUSE_POLICY),
      performance: [],
      memory: [],
    },
    run: null,
  };
}

export function event(
  run: Run,
  at: number,
  task: Task | null,
  type: CookhouseEvent["type"],
  detail: string,
) {
  run.updatedAt = at;
  run.events.push({
    at,
    number: run.events.length + 1,
    taskId: task?.id ?? null,
    type,
    detail: detail.slice(0, 800),
  });
}

export function agentFor(run: Run, task: Task) {
  const agent = run.agents.find((person) => person.id === task.owner);
  requireCondition(agent, "The assignment has no matching agent.");
  return agent;
}

export function taskFor(run: Run, agentId: string) {
  const task = run.tasks.find((item) => item.owner === agentId);
  requireCondition(task, "That agent has no assignment.");
  return task;
}

export function ancestry(run: Run, agent: Agent) {
  const chain: Agent[] = [agent];
  let parentId = agent.parentId;
  while (parentId !== null) {
    const parent = run.agents.find((candidate) => candidate.id === parentId);
    requireCondition(parent && !chain.includes(parent), "Invalid reporting relationship.");
    chain.push(parent);
    parentId = parent.parentId;
  }
  return chain;
}

export function branch(run: Run, agent: Agent) {
  const members = new Set([agent.id]);
  // Recruitment order always places a parent before its children.
  for (const member of run.agents) {
    if (member.parentId && members.has(member.parentId)) members.add(member.id);
  }
  return run.tasks.filter((task) => members.has(task.owner));
}

export function children(run: Run, task: Task) {
  // A temporary assignment follows the destination task, not the chef's original reporting line.
  if (task.kind === "assist") return [];
  return run.tasks.filter(
    (candidate) => candidate.kind !== "assist" && agentFor(run, candidate).parentId === task.owner,
  );
}

export function resolved(run: Run, task: Task): boolean {
  return (
    task.status === "completed" ||
    run.tasks.some((other) => other.replaces === task.id && resolved(run, other))
  );
}

export function settled(task: Task) {
  return (
    task.status === "completed" ||
    task.status === "failed" ||
    task.status === "blocked" ||
    task.status === "cancelled"
  );
}

export function makeTask(
  agent: Agent,
  id: string,
  kind: Task["kind"],
  goal: string,
  at: number,
): Task {
  return {
    id,
    owner: agent.id,
    goal,
    criteria: [],
    outputs: [],
    category: kind,
    dependencies: [],
    priority: 5,
    status: "queued",
    kind,
    summary: "",
    feedback: "",
    failures: 0,
    attempts: [],
    createdAt: at,
    endedAt: null,
    replaces: null,
    verified: false,
  };
}

function rootLimits(policy: CookhousePolicy, at: number) {
  return {
    agents: policy.maxAgents,
    calls: policy.maxCalls,
    depth: policy.maxDepth,
    concurrency: policy.concurrency,
    retries: policy.retries,
    deadline: at + policy.minutes * 60_000,
  };
}

function start(
  projectId: ProjectId,
  profile: Profile,
  idea: string,
  at: number,
  id: string,
  policy: CookhousePolicy,
): Run {
  const coordinator: Agent = {
    id: profile.coordinatorId,
    parentId: null,
    role: "Head chef",
    depth: 0,
    permissions: ["publish", "message", "remember", "review"],
    limits: rootLimits(policy, at),
    override: null,
    createdAt: at,
  };
  if (policy.maxDepth > 0 && policy.maxAgents > 1) coordinator.permissions.push("delegate");
  if (policy.research) coordinator.permissions.push("research");
  const root = makeTask(coordinator, "t1", "coordinate", cleanText(idea, 12_000), at);
  const run: Run = {
    projectId,
    id,
    status: "running",
    createdAt: at,
    updatedAt: at,
    idea: root.goal,
    agents: [coordinator],
    tasks: [root],
    messages: [],
    artifacts: [],
    evidence: [],
    events: [],
    reviews: [],
    notes: [],
    result: "",
    blocker: "",
    pausedAt: null,
    policy: copy(policy),
  };
  event(run, at, root, "objective", "The head chef received your idea.");
  return run;
}

function interrupt(run: Run, at: number, reason: string) {
  for (const task of run.tasks) {
    if (task.status !== "running") continue;
    const attempt = task.attempts.at(-1);
    if (attempt && attempt.endedAt === null) {
      attempt.endedAt = at;
      attempt.outcome = "interrupted";
      attempt.detail = reason;
    }
    task.status = "queued";
    task.feedback = reason;
  }
}

export function block(run: Run, at: number, reason: string) {
  delete run.waitingForProvider;
  interrupt(run, at, reason);
  run.status = "blocked";
  run.blocker = reason;
  event(run, at, null, "blocked", reason);
}

export function failRun(run: Run, at: number, reason: string) {
  interrupt(run, at, reason);
  for (const task of run.tasks) {
    if (settled(task)) continue;
    task.status = task.kind === "coordinate" ? "failed" : "cancelled";
    task.endedAt = at;
  }
  run.status = "failed";
  run.blocker = reason;
  event(run, at, null, "failed", reason);
}

export function recover(run: Run, at: number) {
  if (run.status !== "running") return;
  // These runners are scoped, ephemeral and have no write tools. Published outputs commit
  // with the turn, so only an interrupted, uncommitted generation can need another attempt.
  for (const task of run.tasks.filter((item) => item.status === "running")) {
    const attempt = task.attempts.at(-1);
    if (attempt?.endedAt === null) {
      attempt.outcome = "interrupted";
      attempt.endedAt = at;
      attempt.detail = "The server restarted before a result was committed.";
    }
    task.failures += 1;
    if (task.kind === "assist") {
      task.status = "cancelled";
      task.endedAt = at;
      event(
        run,
        at,
        task,
        "recovered",
        "Released an interrupted helper. The original work is safe.",
      );
      continue;
    }
    task.status = "queued";
    task.feedback =
      "Use the last durable handoff. The prior generation ended before any result was committed.";
    event(
      run,
      at,
      task,
      "recovered",
      "Reconciled an interrupted generation against committed files.",
    );
    if (task.failures > agentFor(run, task).limits.retries) {
      block(
        run,
        at,
        "An interrupted assignment reached its retry limit. Check the saved work before retrying.",
      );
      return;
    }
  }
}

function live(run: Run | CookhouseRun) {
  return run.status === "running" || run.status === "paused" || run.status === "blocked";
}

export function activeMemory(notes: readonly CookhouseMemory[]) {
  const retired = new Set(notes.map((item) => item.supersedes));
  return notes.filter((item) => !retired.has(item.id));
}

export function applyCommand(
  board: Board,
  command: CookhouseCommand,
  at: number,
  objectiveId: string,
) {
  const { run, profile } = board;
  switch (command.action) {
    case "start": {
      requireCondition(
        !run || !live(run),
        "This project already has an open objective. Finish or cancel it first.",
      );
      // Only an authorized settings change can grant connected documents. Starting
      // an objective with a custom policy must never grant new access.
      const policy = {
        ...(command.policy ?? profile.policy),
        resources: profile.policy.resources ?? [],
      };
      const references = command.references ?? [];
      requireCondition(
        references.length <= COOKHOUSE_REFERENCE_FILE_LIMIT,
        "Attach at most four text files.",
      );
      const next = start(
        command.projectId,
        profile,
        command.idea,
        at,
        objectiveId,
        (references.length || policy.resources.length) && !command.allowWebWithReferences
          ? { ...policy, research: false }
          : policy,
      );
      const writes: Content[] = [];
      if (references.length) {
        const names = new Set<string>();
        let bytes = 0;
        next.references = references.map(({ name, content }, index) => {
          const safeName = cleanText(name, 160).normalize("NFC");
          requireCondition(
            !/[\u0000-\u001f\u007f/\\\u202a-\u202e\u2066-\u2069]/u.test(safeName) &&
              !safeName.startsWith(".") &&
              !names.has(safeName.toLowerCase()),
            "Use unique, visible file names without folders.",
          );
          names.add(safeName.toLowerCase());
          requireCondition(
            content.trim().length && content.isWellFormed() && !content.includes("\0"),
            "Reference files must contain UTF-8 text.",
          );
          const size = new TextEncoder().encode(content).length;
          bytes += size;
          requireCondition(
            bytes <= COOKHOUSE_REFERENCE_BYTE_LIMIT,
            "Attach up to 256 KB in total.",
          );
          requireSafe(content);
          const id = `${next.id}:input${index + 1}`;
          writes.push({ id, body: content });
          return { id, name: safeName, bytes: size };
        });
      }
      board.run = next;
      return writes;
    }
    case "configure":
      requireSafe(JSON.stringify(command.policy));
      requireCondition(
        new Set(command.policy.resources?.map((item) => item.id)).size ===
          (command.policy.resources?.length ?? 0),
        "Select each connected document only once.",
      );
      profile.policy = copy(command.policy);
      return;
    case "remember": {
      if (command.supersedes) {
        requireCondition(
          activeMemory(profile.memory).some((item) => item.id === command.supersedes),
          "That note has already changed.",
        );
      }
      profile.memory.push({
        id: command.requestId,
        text: cleanText(command.text, 1200),
        kind: "preference",
        scope: "project",
        author: "human",
        objectiveId: "",
        taskId: "",
        createdAt: at,
        evidence: [],
        supersedes: command.supersedes ?? null,
      });
      return;
    }
  }
  requireCondition(
    run?.id === command.objectiveId && live(run),
    "This objective is no longer active.",
  );
  switch (command.action) {
    case "cancel":
      delete run.waitingForProvider;
      interrupt(run, at, "Stopped by the user.");
      for (const task of run.tasks) {
        if (!settled(task) || task.status === "blocked") {
          task.status = "cancelled";
          task.endedAt = at;
          event(run, at, task, "cancelled", "Assignment cancelled.");
        }
      }
      run.status = "cancelled";
      run.pausedAt = null;
      run.blocker = "";
      event(run, at, null, "cancelled", "The kitchen stopped. Earlier drafts are still available.");
      break;
    case "pause":
      requireCondition(run.status === "running", "Only work in progress can be paused.");
      interrupt(run, at, "Paused by the user. Continue from saved results.");
      run.pausedAt = at;
      run.status = "paused";
      event(run, at, null, "paused", "Work paused.");
      break;
    case "resume":
      requireCondition(
        run.status === "paused" && run.pausedAt !== null,
        "This objective isn’t paused.",
      );
      for (const agent of run.agents) agent.limits.deadline += Math.max(0, at - run.pausedAt);
      run.pausedAt = null;
      run.status = "running";
      event(run, at, null, "resumed", "Work resumed.");
      break;
    case "retry": {
      requireCondition(run.status === "blocked", "Only blocked work can be retried.");
      delete run.waitingForProvider;
      run.status = "running";
      run.blocker = "";
      for (const task of run.tasks) {
        if (task.status === "blocked") {
          task.status = "queued";
          task.endedAt = null;
          task.failures = 0;
        }
      }
      event(run, at, null, "resumed", "Retrying from the last safe step.");
      break;
    }
    case "steer": {
      const text = cleanText(command.text, 4000);
      const root = run.tasks[0]!;
      requireCondition(
        run.messages.filter((message) => message.from === "human").length < 50,
        "This objective has reached its guidance limit.",
      );
      run.messages.push({
        id: command.requestId,
        from: "human",
        to: root.owner,
        kind: "steer",
        text,
        taskId: root.id,
        at,
      });
      // A review based on the old brief must never accept the changed objective.
      interrupt(run, at, "Read the user’s new guidance before continuing.");
      for (const task of run.tasks) {
        if (task.kind === "review" && !settled(task)) {
          task.status = "cancelled";
          task.endedAt = at;
          root.status = "queued";
        }
      }
      root.feedback = text;
      event(run, at, root, "message", "New guidance received.");
      break;
    }
    case "assign": {
      const agent = run.agents.find((member) => member.id === command.agentId);
      requireCondition(agent, "That chef is no longer available.");
      const task = run.tasks.findLast((item) => item.owner === agent.id)!;
      requireCondition(!settled(task) || task.status === "blocked", "This assignment has ended.");
      agent.override = command.selection;
      event(run, at, task, "reassigned", "Updated the model for the next call.");
      break;
    }
  }
}
