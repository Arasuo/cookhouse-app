import { describe, expect, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import { emptyBoard, applyCommand } from "../domain.ts";
import { REVIEW_FILE_CHARACTERS, type Decision } from "../protocol.ts";
import { assembleDelivery } from "./delivery.ts";

function kitchen() {
  const id = ProjectId.make("sample");
  const board = emptyBoard(id);
  applyCommand(
    board,
    { projectId: id, action: "start", idea: "Build a calculator", requestId: "request" },
    100,
    "objective",
  );
  const run = board.run!;
  const task = run.tasks[0]!;
  const recipe = [
    { action: "click", selector: "#add", value: "" },
    { action: "text", selector: "#result", value: "5" },
  ] as const;
  for (const [index, path] of ["index.html", "app.js", "app.js", "style.css"].entries()) {
    run.artifacts.push({
      path,
      id: "file" + index,
      taskId: task.id,
      author: task.owner,
      version: index === 2 ? 2 : 1,
      digest: "a".repeat(64),
      bytes: 30,
      createdAt: 100,
      checks: ["passed"],
      verified: false,
      ...(index === 0 && { browserChecks: recipe.map((step) => ({ ...step })) }),
    });
  }
  const content = [
    { id: "file0", body: "<main>…</main>" },
    { id: "file1", body: "stale()" },
    { id: "file2", body: "current()" },
    { id: "file3", body: "main{}" },
  ];
  const decision: Decision = {
    action: "deliver",
    strategy: "independent",
    summary: "Done",
    rationale: "Reuse checked files",
    criteria: ["usable"],
    messages: [],
    tools: [],
    notes: [],
    assignments: [],
    files: [],
    checks: [],
  };
  return { run, task, recipe, decision, content };
}

describe("integration verification", () => {
  it("keeps the full integrated version in the independent reviewer's context", () => {
    const { run, task, decision, content } = kitchen();
    const files = [{ path: "brief.md", content: "a".repeat(REVIEW_FILE_CHARACTERS) }];
    expect(() => assembleDelivery(run, task, { ...decision, files }, content)).toThrow(
      /entire delivery/,
    );
    // A long obsolete version cannot take the current version's place.
    content[1]!.body = "b".repeat(REVIEW_FILE_CHARACTERS);
    expect(assembleDelivery(run, task, decision, content).files).toHaveLength(3);
  });
  it("runs the saved interactions against the entire current set when a manager joins by reference", () => {
    const { run, task, recipe, decision, content } = kitchen();
    expect(assembleDelivery(run, task, decision, content)).toEqual({
      recipes: new Map([["index.html", recipe]]),
      files: [
        { path: "index.html", content: "<main>…</main>" },
        { path: "app.js", content: "current()" },
        { path: "style.css", content: "main{}" },
      ],
    });
  });
  it("overlays one file and keeps its dependent scripts, styles and interaction checks", () => {
    const { run, task, recipe, decision, content } = kitchen();
    const update = { path: "app.js", content: "corrected()" };
    const result = assembleDelivery(run, task, { ...decision, files: [update] }, content);
    expect(result.files).toHaveLength(3);
    expect(result.files[1]).toEqual(update);
    expect(result.recipes.get("index.html")).toEqual(recipe);
    expect(() => assembleDelivery(run, task, decision, content.slice(1))).toThrow(/missing/);
  });
  it("keeps a second site's own tests and prevents a recipe from testing an unrelated page", () => {
    const { run, task, recipe, decision, content } = kitchen();
    const submitted = {
      ...decision,
      files: [{ path: "events/index.html", content: "<main>Event</main>" }],
      checks: [{ action: "text", selector: "main", value: "Event", page: "events/index.html" }],
    } as const;
    const result = assembleDelivery(run, task, submitted, content);
    expect(result.recipes.get("index.html")).toEqual(recipe);
    expect(result.recipes.get("events/index.html")).toEqual([
      { action: "text", selector: "main", value: "Event" },
    ]);
    expect(() =>
      assembleDelivery(
        run,
        task,
        { ...submitted, checks: [{ ...submitted.checks[0], page: "index.html" }] },
        content,
      ),
    ).toThrow(/name the HTML/);
  });
});
