import type {
  CookhouseArtifact,
  CookhouseMemory,
  CookhouseRun,
  CookhouseSnapshot,
  CookhouseTask,
} from "@t3tools/contracts";

export const isLive = (status: CookhouseRun["status"]) =>
  status === "running" || status === "paused" || status === "blocked";

export function chefStatus(status: CookhouseRun["status"], task?: CookhouseTask) {
  if (!task) return "idle";
  if (
    task.status === "completed" ||
    task.status === "failed" ||
    task.status === "blocked" ||
    task.status === "cancelled"
  ) {
    return task.status;
  }
  return status === "running" ? task.status : status;
}

export function kitchenCrew(snapshot: CookhouseSnapshot | null, headChef: string) {
  const run = snapshot?.run;
  const head = run?.agents.find((person) => person.parentId === null);
  const tasks = new Map(run?.tasks.map((task) => [task.owner, task]));
  const coordinator = {
    id: head?.id ?? snapshot?.profile.coordinatorId ?? "head",
    name: headChef,
    status: run && head ? chefStatus(run.status, tasks.get(head.id)) : "idle",
  };
  type Station = {
    id: string;
    name: string;
    chefs: (typeof coordinator & { helping?: string; chefKey?: string })[];
  };
  const stations: Station[] = [];
  const byMember = new Map<string, Station>();
  if (run && isLive(run.status)) {
    // A shift can move a chef to an earlier or later station without changing the org chart.
    // Find the original stations first, then seat only chefs with unfinished assignments.
    for (const agent of run.agents) {
      if (agent.parentId === null) continue;
      const task = run.tasks.find((item) => item.owner === agent.id);
      let station = byMember.get(agent.parentId);
      if (!station) {
        station = { id: agent.id, name: task?.category || agent.role, chefs: [] };
        stations.push(station);
      }
      byMember.set(agent.id, station);
    }
    for (const agent of run.agents) {
      if (agent.parentId === null) continue;
      const task = tasks.get(agent.id);
      if (
        !task ||
        task.endedAt !== null ||
        ["completed", "failed", "cancelled"].includes(task.status)
      )
        continue;
      const target = task.assists ? run.tasks.find((item) => item.id === task.assists) : undefined;
      const station = byMember.get(target?.owner ?? agent.id);
      if (!station) continue;
      const recipient = target && run.agents.find((person) => person.id === target.owner);
      station.chefs.push({
        id: agent.id,
        ...(agent.chefKey && { chefKey: agent.chefKey }),
        name: agent.role,
        status: chefStatus(run.status, task),
        ...(recipient && { helping: recipient.role }),
      });
    }
  }
  return { coordinator, stations: stations.filter((station) => station.chefs.length) };
}

export function currentNotes(notes: readonly CookhouseMemory[]) {
  const retired = new Set(notes.map((note) => note.supersedes));
  return notes.filter((note) => !retired.has(note.id)).toReversed();
}

export function fileVersions(artifacts: readonly CookhouseArtifact[]) {
  const latest = new Map<string, CookhouseArtifact>();
  const earlier: CookhouseArtifact[] = [];
  for (const file of artifacts) {
    const previous = latest.get(file.path);
    if (!previous || file.version > previous.version) {
      if (previous) earlier.push(previous);
      latest.set(file.path, file);
    } else {
      earlier.push(file);
    }
  }
  const files = Array.from(latest.values());
  return {
    verified: files.filter((file) => file.verified),
    drafts: files.filter((file) => !file.verified),
    earlier: earlier.toReversed(),
  };
}
