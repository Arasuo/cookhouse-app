import { type Run, type Task, agentFor, ancestry } from "./domain.ts";

// The file directory contains only completed, current handoffs. Peers can share within their
// own department. A cross-department file needs an explicit prerequisite or addressed message.
// Nothing from a different objective, a private note or a running draft is made discoverable.
export function sharedHandoffs(run: Run, task: Task) {
  const member = agentFor(run, task);
  if (!member.permissions.includes("remember") || !member.permissions.includes("message"))
    return [];
  const lead = ancestry(run, member).at(-2);
  const shared = new Set(task.dependencies);
  for (const message of run.messages) {
    if (message.to === member.id && message.from !== "human") shared.add(message.taskId);
  }
  return run.artifacts.filter((file) => {
    if (run.artifacts.some((next) => next.path === file.path && next.version > file.version))
      return false;
    const source = run.tasks.find((item) => item.id === file.taskId);
    if (source?.status !== "completed") return false;
    return !lead || shared.has(source.id) || ancestry(run, agentFor(run, source)).includes(lead);
  });
}
