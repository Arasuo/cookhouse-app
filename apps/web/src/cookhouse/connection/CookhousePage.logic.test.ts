import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { kitchenProjects, matchesKitchenTarget } from "./CookhousePage.logic";

const local = EnvironmentId.make("local");
const remote = EnvironmentId.make("remote");
const id = ProjectId.make("shared");

it("keeps a project copied to another machine separately selectable without changing the active server id", () => {
  const projects = [
    { environmentId: local, id, title: "App" },
    { environmentId: remote, id, title: "App" },
  ];
  const labels = new Map([
    [local, "Laptop"],
    [remote, "Studio"],
  ]);
  const options = kitchenProjects(projects, local, labels);
  const selected = options.find((item) => item.id === id)!;
  const other = options.find((item) => item.id !== id)!;
  expect(selected.ref).toEqual({ environmentId: local, projectId: id });
  expect(other.ref).toEqual({ environmentId: remote, projectId: id });
  expect(other.name).not.toBe(selected.name);
  const switched = kitchenProjects(projects, other.ref.environmentId, labels);
  expect(switched.find((item) => item.id === id)?.ref).toEqual(other.ref);
});

it("only lets a first start create a project and rejects commands left over from a different project or objective", () => {
  const start = {
    action: "start",
    requestId: "first",
    projectId: ProjectId.make("new"),
    idea: "Build a game",
  } as const;
  expect(matchesKitchenTarget(start, null, null)).toBe(true);
  expect(matchesKitchenTarget({ ...start, projectId: id }, null, null)).toBe(false);
  expect(
    matchesKitchenTarget({ ...start, action: "remember", text: "Keep it short" }, null, null),
  ).toBe(false);
  const pause = { action: "pause", requestId: "pause", projectId: id, objectiveId: "a" } as const;
  expect(matchesKitchenTarget(pause, id, "a")).toBe(true);
  expect(matchesKitchenTarget(pause, ProjectId.make("another"), "a")).toBe(false);
  expect(matchesKitchenTarget(pause, id, "b")).toBe(false);
});
