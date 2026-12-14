import { expect, it } from "vite-plus/test";
import {
  type CookhouseAgent,
  type CookhouseSnapshot,
  type CookhouseTask,
  DEFAULT_COOKHOUSE_POLICY,
  ProjectId,
} from "@t3tools/contracts";
import { kitchenCrew } from "./kitchen.logic";

const projectId = ProjectId.make("test");
const policy = DEFAULT_COOKHOUSE_POLICY;
function chef(role: string, parentId: string | null): CookhouseAgent {
  return {
    id: role,
    role,
    parentId,
    chefKey: "key-" + role,
    depth: parentId ? 1 : 0,
    permissions: ["message"],
    limits: { agents: 1, calls: 4, concurrency: 1, depth: 0, retries: 1, deadline: 1000 },
    override: null,
    createdAt: 1,
  };
}
function shift(owner: string, status: CookhouseTask["status"], assists?: string): CookhouseTask {
  return {
    id: assists ? "shift-" + owner : owner,
    owner,
    goal: "Make a flyer",
    criteria: [],
    outputs: [],
    category: owner,
    dependencies: [],
    priority: 5,
    status,
    kind: assists ? "assist" : owner === "head" ? "coordinate" : "work",
    ...(assists && { assists }),
    summary: "",
    feedback: "",
    failures: 0,
    attempts: [],
    createdAt: 1,
    endedAt: status === "completed" ? 2 : null,
    replaces: null,
    verified: false,
  };
}
function snapshot(...shifts: CookhouseTask[]): CookhouseSnapshot {
  return {
    projectId,
    revision: 3,
    providers: [],
    history: [],
    profile: { coordinatorId: "head", performance: [], memory: [], policy },
    run: {
      id: "idea",
      projectId,
      idea: "Community day",
      policy,
      status: "running",
      createdAt: 1,
      updatedAt: 3,
      agents: [chef("head", null), chef("writer", "head"), chef("artist", "head")],
      tasks: [
        shift("head", "waiting"),
        shift("writer", "completed"),
        shift("artist", "running"),
        ...shifts,
      ],
      messages: [],
      artifacts: [],
      evidence: [],
      events: [],
      reviews: [],
      notes: [],
      result: "",
      blocker: "",
      pausedAt: null,
    },
  };
}

it("moves a released chef to the receiving station and clears the bench after the handoff", () => {
  const alone = kitchenCrew(snapshot(), "Head");
  expect(alone.stations.map((station) => station.name)).toEqual(["artist"]);
  const working = kitchenCrew(snapshot(shift("writer", "running", "artist")), "Head");
  expect(working.stations).toHaveLength(1);
  expect(working.stations[0]?.chefs).toEqual([
    { id: "writer", name: "writer", chefKey: "key-writer", status: "running", helping: "artist" },
    { id: "artist", name: "artist", chefKey: "key-artist", status: "running" },
  ]);
  expect(kitchenCrew(snapshot(shift("writer", "completed", "artist")), "Head")).toEqual(alone);
});

it.each(["cancelled", "failed", "completed"] as const)(
  "leaves only the head on a %s kitchen floor",
  (status) => {
    const state = snapshot();
    expect(kitchenCrew({ ...state, run: { ...state.run!, status } }, "Head")).toEqual({
      coordinator: { id: "head", name: "Head", status },
      stations: [],
    });
  },
);
