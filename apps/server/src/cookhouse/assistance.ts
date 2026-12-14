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
import { allowance } from "./routing.ts";
import { cleanText, requireCondition } from "./safety.ts";

function supervisor(run: Run, target: Task) {
  const parentId = agentFor(run, target).parentId;
  return run.agents.find((agent) => agent.id === parentId);
}

export function awaitingHelp(run: Run, task: Task) {
  // A result can arrive while the recipient is already working. Hold its *next* turn,
  // or its manager's integration turn, until the handoff is available.
  const open = run.tasks.filter((other) => other.assists && !settled(other));
  if (!open.length || task.kind === "assist") return false;
  const reports = children(run, task);
  return open.some(
    (other) => other.assists === task.id || reports.some((child) => child.id === other.assists),
  );
}

export function helpBudget(run: Run, helper: Agent, recipient: Task) {
  const original = allowance(run, helper);
  const manager = supervisor(run, recipient);
  if (!manager) return original;
  const destination = allowance(run, manager);
  // Each branch pays for the shift. Keep every outstanding owner's next turn,
  // including each lead's integration, plus the head chef's independent review.
  const leads = new Set([...ancestry(run, helper).slice(1), ...ancestry(run, manager)]);
  let calls = original.calls;
  for (const lead of leads) {
    const pending = branch(run, lead).filter((task) => !settled(task) && task.kind !== "assist");
    const reserve = pending.length + Number(!lead.parentId);
    calls = Math.min(calls, allowance(run, lead).calls - reserve);
  }
  return {
    ...original,
    calls,
    slots: Math.min(original.slots, destination.slots),
    deadline: Math.min(original.deadline, destination.deadline),
  };
}

const station = (run: Run, agent: Agent) => ancestry(run, agent).at(-2)?.id;

function latestRequest(run: Run, work: Task) {
  return run.messages.findLast((message) => message.kind === "help" && message.taskId === work.id);
}

function need(run: Run, task: Task) {
  if (task.kind !== "work" || settled(task) || !agentFor(run, task).permissions.includes("message"))
    return 0;
  const prior = run.tasks.findLast((other) => other.assists === task.id);
  if (prior && !settled(prior)) return 0;
  const request = latestRequest(run, task);
  if (request) {
    if (!prior || request.at > prior.createdAt) return 100;
    // Message order also distinguishes a follow-up in the same clock tick.
    const reply = run.messages.findLast(
      (message) => message.taskId === prior.id && message.kind === "reply",
    );
    if (reply && run.messages.indexOf(request) > run.messages.indexOf(reply)) return 100;
  }
  if (prior) return 0;
  if (
    task.failures ||
    children(run, task).some((child) => child.status === "failed" || child.status === "blocked")
  )
    return 80;
  if (run.evidence.some((source) => source.taskId === task.id)) return 50;
  if (task.status === "running" && (task.criteria.length > 1 || task.outputs.length > 1)) return 30;
  return 0;
}

export function helpDemand(run: Run) {
  return run.tasks
    .map((target) => ({ target, score: need(run, target) }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || b.target.priority - a.target.priority);
}

// The end of the original shift is a scheduling boundary only. A null value means
// its kitchen is still active. Never copy these times into another kitchen's run.
export type Roster = { released: Map<string, number | null>; busy: Set<string> };

// Between projects transfer only a random-looking roster key. The destination owns a
// fresh, one-turn, message-only assignment. No role, login, files, notes or prior prompt
// cross the project boundary. Its policy and call budget apply to the visiting chef.
function visitor(run: Run, roster: Roster, now: number): Agent | undefined {
  const head = run.agents[0]!;
  const budget = allowance(run, head);
  if (
    budget.depth < 1 ||
    budget.agents < 2 ||
    !head.permissions.includes("delegate") ||
    !head.permissions.includes("message")
  )
    return;
  // A previous visit is a spent one-turn identity. A later visit needs a new
  // allocation, and must never bypass a local chef's own limits.
  const visits = new Map<string, number>();
  for (const member of run.agents) {
    if (!member.chefKey) continue;
    const task = taskFor(run, member.id);
    const count = visits.get(member.chefKey) ?? 0;
    visits.set(member.chefKey, task.kind === "assist" && settled(task) ? count + 1 : Infinity);
  }
  let key: string | undefined;
  let fewest = Infinity;
  for (const [candidate, endedAt] of roster.released) {
    // Time is measured to the millisecond. Two kitchens can start and hand off
    // within one clock tick, especially with a fast local provider.
    if (endedAt !== null && endedAt < run.createdAt) continue;
    const count = visits.get(candidate) ?? 0;
    if (roster.busy.has(candidate) || count >= fewest) continue;
    key = candidate;
    fewest = count;
    if (!count) break;
  }
  if (!key) return;
  return {
    chefKey: key,
    id: `${run.id}-${run.agents.length + 1}`,
    parentId: head.id,
    depth: 1,
    role: "Visiting chef",
    createdAt: now,
    permissions: ["message"],
    limits: {
      agents: 1,
      calls: 1,
      depth: 0,
      concurrency: 1,
      retries: 0,
      deadline: budget.deadline,
    },
    override: null,
  };
}

/** Called under the claim transaction, after primary work gets first access to the slots. */
export function* assistanceOffers(run: Run, now: number, roster?: Roster) {
  const head = run.agents[0]!;
  for (const { target } of helpDemand(run)) {
    if (allowance(run, head).slots < 1) return;
    const destination = agentFor(run, target);
    const help = latestRequest(run, target);
    const available = run.agents.filter(
      (person) =>
        person.parentId &&
        !(person.chefKey && roster?.busy.has(person.chefKey)) &&
        person.id !== target.owner &&
        person.permissions.includes("message") &&
        taskFor(run, person.id).kind === "work" &&
        taskFor(run, person.id).status === "completed" &&
        !run.tasks.some((task) => task.owner === person.id && !settled(task)),
    );
    const rank = (person: Agent) =>
      Number(help?.to === person.id) * 10 +
      Number(station(run, destination) !== station(run, person)) * 4 +
      Number(taskFor(run, person.id).category === target.category) * 2 -
      run.tasks.filter((task) => task.owner === person.id && task.kind === "assist").length;
    const guest = roster && visitor(run, roster, now);
    available.sort((a, b) => rank(b) - rank(a));
    if (guest) available.push(guest);
    for (const helper of available) {
      const question = help?.text ?? target.feedback;
      const task = makeTask(
        helper,
        `t${run.tasks.length + 1}`,
        "assist",
        `Help ${destination.role} with ${question || target.goal}`.slice(0, 3500),
        now,
      );
      task.category = target.category;
      task.assists = target.id;
      task.criteria = [...target.criteria];
      task.outputs = ["A specific solution, correction, or useful check for the receiving team."];
      if (helper !== guest) task.dependencies = [taskFor(run, helper.id).id];
      task.priority = target.priority;
      if (helper === guest) run.agents.push(helper);
      try {
        yield task;
      } finally {
        // An offer without an eligible provider never becomes a persisted agent.
        if (helper === guest && !run.tasks.includes(task)) run.agents.pop();
      }
      if (run.tasks.includes(task)) break;
    }
  }
}

export function handOffHelp(run: Run, task: Task, advice: string, at: number) {
  const target = run.tasks.find((item) => item.id === task.assists);
  requireCondition(
    task.kind === "assist" && target?.kind === "work" && target.owner !== task.owner,
    "Help requires a different active assignment.",
  );
  const text = cleanText(advice, 2000);
  task.summary = text;
  task.status = "completed";
  task.endedAt = at;
  const recipients = new Set([target.owner, supervisor(run, target)?.id]);
  for (const to of recipients) {
    if (!to || to === task.owner) continue;
    run.messages.push({
      id: `m${run.messages.length + 1}`,
      taskId: task.id,
      from: task.owner,
      to,
      at,
      kind: "reply",
      text: `For ${agentFor(run, target).role} · ${text}`,
    });
  }
  event(
    run,
    at,
    task,
    "message",
    `${agentFor(run, task).role} sent help to ${agentFor(run, target).role}.`,
  );
}
