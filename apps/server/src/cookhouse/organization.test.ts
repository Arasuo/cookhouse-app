import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_COOKHOUSE_POLICY,
  ProjectId,
  ProviderInstanceId,
  type CookhouseCandidate,
  type CookhousePolicy,
} from "@t3tools/contracts";
import { applyCommand, emptyBoard, recover, type Run } from "./domain.ts";
import { recruit } from "./delegation.ts";
import { type Assignment, type Decision, contextFor } from "./protocol.ts";
import { allowance, chooseModel } from "./routing.ts";
import { claimReady, reject, validateGraph } from "./scheduler.ts";
import { checkDecision, settle, latestFiles } from "./settlement.ts";
import { artifactPath, requireSafe } from "./safety.ts";
import { SUBSCRIPTION_MODEL_UNAVAILABLE } from "../textGeneration/subscription.ts";

const projectId = ProjectId.make("p");
const candidates: CookhouseCandidate[] = [2, 1].map((rank) => ({
  instanceId: ProviderInstanceId.make(`provider${rank}`),
  provider: `Provider ${rank}`,
  model: "synthetic",
  label: `Candidate ${rank}`,
  isDefault: false,
  rank,
  contextWindow: 64000,
  available: true,
  reason: null,
}));

function assignment(key: string, extra: Partial<Assignment> = {}): Assignment {
  return {
    key,
    role: key,
    goal: `Make the ${key} asset`,
    skill: "design",
    criteria: ["Readable"],
    outputs: [`${key}.md`],
    priority: 5,
    dependsOn: [],
    canDelegate: false,
    needsResearch: false,
    replaces: "",
    ...extra,
  };
}
function answer(extra: Partial<Decision> = {}): Decision {
  return {
    action: "deliver",
    strategy: "independent",
    rationale: "This is an isolated unit of work.",
    summary: "The asset is ready.",
    criteria: ["Readable"],
    assignments: [],
    tools: [],
    files: [],
    checks: [],
    notes: [],
    messages: [],
    ...extra,
  };
}
function kitchen(overrides: Partial<CookhousePolicy> = {}) {
  const board = emptyBoard(projectId);
  const policy = { ...DEFAULT_COOKHOUSE_POLICY, ...overrides };
  applyCommand(
    board,
    { projectId, action: "start", requestId: "request", idea: "Design the launch.", policy },
    100,
    "job",
  );
  const run = board.run!;
  const { profile } = board;
  const claim = () => claimReady(run, profile, candidates, 110, 10);
  const deliver = (taskId: string, extra: Partial<Decision> = {}) => {
    const task = run.tasks.find((item) => item.id === taskId)!;
    const attempt = task.attempts.at(-1)!;
    const decision = answer(extra);
    const ticket = {
      taskId,
      attemptId: attempt.id,
      selection: attempt.selection,
      objectiveId: run.id,
      deadline: 100000,
    };
    return settle(
      profile,
      run,
      ticket,
      {
        decision,
        files: decision.files.map((file) => ({
          ...file,
          checks: ["Readable"],
          digest: file.content[0]!.repeat(64),
        })),
        sources: [],
        toolNotes: [],
      },
      112,
    );
  };
  const plan = (taskId: string, assignments: Assignment[]) =>
    deliver(taskId, { action: "delegate", strategy: "branch", assignments });
  return { board, profile, run, claim, deliver, plan };
}
function active(run: Run) {
  return run.tasks.filter((item) => item.status === "running").map((item) => item.id);
}

it("can answer a simple question without spending a second call or recording a verified result", () => {
  const { run, profile, claim, deliver } = kitchen({ maxAgents: 1, maxDepth: 0, maxCalls: 1 });
  run.idea = run.tasks[0]!.goal = "What is a haiku?";
  claim();
  deliver("t1", { action: "answer", criteria: [], summary: "A short Japanese poetic form." });
  expect(run.status).toBe("completed");
  expect(run.agents).toHaveLength(1);
  expect(run.tasks[0]?.verified).toBe(false);
  expect(profile.performance).toHaveLength(0);
  expect(profile.memory).toHaveLength(0);
  expect(run.reviews).toHaveLength(0);
});
it("requires a real review for deliverables, tools, and delegated work", () => {
  const { run, claim } = kitchen();
  claim();
  const task = run.tasks[0]!;
  const reply = answer({ action: "answer" });
  expect(() => checkDecision(run, task, reply)).toThrow(/simple question/);
  run.idea = "Could you make a new poster?";
  expect(() =>
    checkDecision(run, task, { ...reply, files: [{ path: "poster.html", content: "Hello" }] }),
  ).toThrow(/Files/);
  expect(() =>
    checkDecision(run, task, { ...reply, tools: [{ tool: "search", input: "poster" }] }),
  ).toThrow(/tools/);
  expect(() => checkDecision(run, task, { ...reply, summary: "a".repeat(601) })).toThrow(
    /simple question/,
  );
});

describe("the application owns the organization", () => {
  it("keeps the proposed occupation separate from untrusted routing claims", () => {
    const { run, claim, plan } = kitchen();
    claim();
    plan("t1", [
      assignment("Copy", { role: "Copy editor — local_2 / sample-4-1" }),
      assignment("Photo", { role: "Photography (provider: Someone)" }),
      assignment("Design", { role: "Visual designer — web and print" }),
    ]);
    expect(run.agents.slice(1).map((person) => person.role)).toEqual([
      "Copy editor",
      "Photography",
      "Visual designer — web and print",
    ]);
    expect(run.agents.every((person) => person.override === null)).toBe(true);
    expect(claim().every((ticket) => ticket.selection.model === "synthetic")).toBe(true);
  });
  it("resolves individual, named and general role selections within the project account list", () => {
    const primary = candidates[0]!;
    const alternate = candidates[1]!;
    const { run, profile, claim, plan } = kitchen({
      preferred: primary,
      overrides: [
        { role: "work", selection: alternate },
        { role: "EDITOR", selection: primary },
      ],
    });
    claim();
    plan("t1", [assignment("Editor"), assignment("Analyst")]);
    const editor = run.tasks[1]!;
    const analyst = run.tasks[2]!;
    expect(chooseModel(run, profile, editor, candidates)).toBe(primary);
    expect(chooseModel(run, profile, analyst, candidates)).toBe(alternate);
    run.agents[1]!.override = alternate;
    expect(chooseModel(run, profile, editor, candidates)).toBe(alternate);
    run.policy.allowedProviders = [primary.instanceId];
    expect(chooseModel(run, profile, editor, candidates)).toBeNull();
    expect(chooseModel(run, profile, analyst, candidates)).toBeNull();
  });
  it("avoids a model rejected by this subscription on later assignments without overriding a pin", () => {
    const { profile, run, claim, plan } = kitchen();
    const [first] = claim();
    reject(run, first!, 111, SUBSCRIPTION_MODEL_UNAVAILABLE, "error");
    expect(claim()[0]!.selection.instanceId).not.toBe(first!.selection.instanceId);
    plan("t1", [assignment("Strategy")]);
    const child = run.tasks[1]!;
    expect(chooseModel(run, profile, child, candidates)?.instanceId).not.toBe(
      first!.selection.instanceId,
    );
    run.agents[1]!.override = first!.selection;
    expect(chooseModel(run, profile, child, candidates)).toBeNull();
  });
  it("runs independent departments together, suspends managers, adds a specialist mid-flight, joins prerequisites and verifies a coherent delivery", () => {
    const { run, profile, claim, deliver, plan } = kitchen({ concurrency: 2 });
    expect(claim()[0]?.taskId).toBe("t1");
    plan("t1", [
      assignment("Product", { canDelegate: true }),
      assignment("Market"),
      assignment("Launch", { dependsOn: ["Market", "Product"] }),
    ]);
    expect(claim().map((item) => item.taskId)).toEqual(["t2", "t3"]);
    expect(claim()).toEqual([]);
    plan("t2", [assignment("Prototype"), assignment("Copy")]);
    expect(claim().map((item) => item.taskId)).toEqual(["t5"]);
    expect(active(run)).toEqual(["t3", "t5"]);
    deliver("t3", { files: [{ path: "market.md", content: "Findings" }] });
    claim();
    expect(active(run)).toEqual(["t5", "t6"]);
    deliver("t5", { files: [{ path: "app.html", content: "A prototype" }] });
    deliver("t6");
    expect(claim().map((item) => item.taskId)).toEqual(["t2"]);
    plan("t2", [assignment("Unexpected contrast fix", { dependsOn: ["t5"] })]);
    expect(claim().map((item) => item.taskId)).toEqual(["t7"]);
    deliver("t7");
    claim();
    deliver("t2", { files: [{ path: "app.html", content: "Better contrast" }] });
    expect(claim()[0]?.taskId).toBe("t4");
    const ctx = contextFor(profile, run, run.tasks[3]!, []);
    expect(ctx.files.map((item) => item.path)).toContain("market.md");
    deliver("t4");
    expect(claim()[0]?.taskId).toBe("t1");
    deliver("t1", {
      notes: [
        {
          kind: "decision",
          text: "Use high contrast.",
          scope: "project",
          evidence: [],
          supersedes: "",
        },
      ],
    });
    expect(run.status).toBe("running");
    expect(run.artifacts.every((file) => !file.verified)).toBe(true);
    const reviewer = claim()[0]!;
    expect(reviewer.taskId).toBe("t8");
    expect(reviewer.selection.instanceId).not.toBe(run.tasks[0]!.attempts[0]!.selection.instanceId);
    settle(
      profile,
      run,
      reviewer,
      {
        verdict: {
          passed: true,
          findings: [
            {
              criterion: "Readable",
              met: true,
              evidence: "Compared the revised text and background.",
            },
          ],
          corrections: [],
        },
      },
      120,
    );
    expect(run.status).toBe("completed");
    expect(latestFiles(run.artifacts).every((file) => file.verified)).toBe(true);
    expect(
      run.artifacts
        .filter((file) => file.path === "app.html")
        .map((file) => [file.version, file.verified]),
    ).toEqual([
      [1, false],
      [2, true],
    ]);
    expect(run.events.map((item) => item.number)).toEqual(run.events.map((_, i) => i + 1));
    expect(run.events.at(-1)?.type).toBe("delivered");
    expect(profile.memory.map((item) => item.kind)).toEqual(["decision", "verified"]);
    expect(profile.performance.length).toBeGreaterThan(0);
  });

  it("rejects implicit manager deadlocks, explicit cycles, recursion and self-granted research", () => {
    const { run } = kitchen({ research: false });
    const root = run.tasks[0]!;
    expect(() => recruit(run, root, [assignment("manual", { needsResearch: true })], 100)).toThrow(
      /Research/,
    );
    expect(() => recruit(run, root, [assignment("echo", { goal: root.goal })], 100)).toThrow(
      /recursively/,
    );
    expect(() =>
      recruit(
        run,
        root,
        [assignment("a", { dependsOn: ["b"] }), assignment("b", { dependsOn: ["a"] })],
        100,
      ),
    ).toThrow(/wait/);
    run.tasks[1]!.dependencies = ["t1"];
    expect(() => validateGraph(run)).toThrow(/wait/);
  });

  it("spends hierarchical allocations atomically, bounds retry loops and refuses unknown hard ceilings", () => {
    const { run, claim, plan } = kitchen({ maxDepth: 1, maxAgents: 4, maxCalls: 7 });
    claim();
    plan("t1", [assignment("A", { canDelegate: true }), assignment("B")]);
    const issued = claim();
    expect(issued).toHaveLength(2);
    const agent = run.agents[1]!;
    expect(allowance(run, agent).depth).toBe(0);
    expect(agent.permissions).not.toContain("delegate");
    expect(() => recruit(run, run.tasks[1]!, [assignment("C")], 101)).toThrow(/authority/);
    reject(run, issued[0]!, 111, "Provider unavailable", "error");
    const replacement = claim()[0]!;
    expect(replacement.selection.instanceId).not.toBe(issued[0]?.selection.instanceId);
    reject(run, replacement, 112, "Provider unavailable", "error");
    expect(run.tasks[1]!.status).toBe("failed");
    expect(run.tasks[2]!.status).toBe("running");
    for (const overrides of [{ maxTokens: 100 }, { maxCostMicros: 0 }]) {
      const constrained = kitchen(overrides);
      expect(constrained.claim()).toEqual([]);
      expect(constrained.run.status).toBe("blocked");
      expect(constrained.run.tasks[0]!.attempts).toHaveLength(0);
    }
  });

  it("keeps cancelled generations from publishing after pause, resume and restart", () => {
    const { run, board, profile, claim, plan } = kitchen();
    claim();
    plan("t1", [assignment("One"), assignment("Two")]);
    const stale = claim()[0]!;
    const act = (action: "pause" | "resume" | "cancel") =>
      applyCommand(
        board,
        { action, requestId: action, projectId, objectiveId: run.id },
        115,
        "unused",
      );
    act("pause");
    expect(active(run)).toEqual([]);
    expect(claim()).toEqual([]);
    act("resume");
    claim();
    recover(run, 119);
    expect(active(run)).toEqual([]);
    const inFlight = claim()[0]!;
    expect(inFlight.attemptId).not.toBe(stale.attemptId);
    act("cancel");
    expect(run.tasks.every((task) => task.status === "cancelled")).toBe(true);
    const saved = structuredClone(run);
    for (const item of [stale, inFlight]) {
      settle(
        profile,
        run,
        item,
        { decision: answer(), files: [], sources: [], toolNotes: [] },
        130,
      );
    }
    expect(run).toEqual(saved);
  });

  it("routes around an offline provider, honors explicit agent overrides and stops at the wall-clock deadline", () => {
    const { run, profile } = kitchen({ minutes: 1 });
    const agent = run.agents[0]!;
    const task = run.tasks[0]!;
    const available = [{ ...candidates[0]!, available: false }, candidates[1]!];
    expect(chooseModel(run, profile, task, available)).toEqual(candidates[1]);
    agent.override = { instanceId: candidates[0]!.instanceId, model: candidates[0]!.model };
    expect(chooseModel(run, profile, task, available)).toBeNull();
    expect(claimReady(run, profile, available, 60_100, 1)).toEqual([]);
    expect(run.status).toBe("failed");
  });

  it("sends review failures back for correction without marking the draft or project knowledge verified", () => {
    const { run, profile, claim, deliver } = kitchen({ retries: 1 });
    for (let round = 0; round < 2; round++) {
      claim();
      deliver("t1", { files: [{ path: "memo.md", content: round === 0 ? "A draft" : "B draft" }] });
      const review = claim()[0]!;
      settle(
        profile,
        run,
        review,
        {
          verdict: {
            passed: false,
            findings: [{ criterion: "Readable", met: false, evidence: "Unexplained jargon" }],
            corrections: ["Rewrite for beginners."],
          },
        },
        120,
      );
      expect(run.status).toBe(round === 0 ? "running" : "failed");
    }
    expect(profile.memory).toHaveLength(0);
    expect(run.artifacts.every((file) => !file.verified)).toBe(true);
    expect(run.reviews).toHaveLength(2);
    expect(run.agents).toHaveLength(2);
  });

  it("keeps branch notes isolated and rejects credential-like strings and unsafe file names", () => {
    const { run, claim, profile, deliver, plan } = kitchen();
    claim();
    plan("t1", [assignment("First"), assignment("Second")]);
    claim();
    deliver("t2", {
      notes: [
        {
          kind: "observation",
          text: "Internal scratch",
          scope: "branch",
          evidence: [],
          supersedes: "",
        },
      ],
      messages: [{ to: run.tasks[2]!.owner, kind: "finding", text: "Approved size is 20." }],
    });
    const ctx = contextFor(profile, run, run.tasks[2]!, []);
    expect(ctx.memory).toHaveLength(0);
    expect(ctx.messages.at(-1)?.text).toBe("Approved size is 20.");
    expect(() => requireSafe("Bearer sample-only-example-secret")).toThrow(/credential/);
    for (const path of [
      "../bad",
      "a/.git/hooks/demo",
      "/root",
      "C:\\Users",
      "aux.txt",
      "x.command",
      "a/../b",
    ]) {
      expect(() => artifactPath(path)).toThrow();
    }
  });
  it("carries a completed department’s nested outputs through dependencies without leaking unrelated work", () => {
    const { run, claim, profile, plan, deliver } = kitchen({ concurrency: 3 });
    claim();
    plan("t1", [
      assignment("Research", { canDelegate: true }),
      assignment("Strategy", { dependsOn: ["Research"], canDelegate: true }),
      assignment("Unrelated"),
    ]);
    claim();
    plan("t2", [assignment("Specialist")]);
    claim();
    deliver("t4", { files: [{ path: "other.md", content: "Separate" }] });
    deliver("t5", { files: [{ path: "evidence.md", content: "Observations" }] });
    claim();
    deliver("t2");
    claim();
    plan("t3", [assignment("Writer")]);
    claim();
    const writer = run.tasks.find((item) => item.goal === "Make the Writer asset")!;
    const context = contextFor(profile, run, writer, []);
    expect(context.files.map((file) => file.path)).toEqual(["evidence.md"]);
    expect(context.reports.map((item) => item.role)).toContain("Specialist");
    expect(context.reports.map((item) => item.role)).not.toContain("Unrelated");
  });

  it("allows a new editor to revise only a version explicitly handed off by its manager", () => {
    const { run, claim, profile, plan, deliver } = kitchen();
    claim();
    plan("t1", [assignment("Writer")]);
    claim();
    deliver("t2", {
      files: [
        { path: "script.md", content: "First" },
        { path: "reference.md", content: "Source" },
      ],
    });
    claim();
    plan("t1", [
      assignment("New editor", {
        goal: "Revise script.md using reference.md",
        outputs: ["script.md"],
      }),
    ]);
    const editor = run.tasks[2]!;
    expect(editor.dependencies).toEqual(["t2"]);
    expect(editor.revisionOf).toEqual([run.artifacts[0]!.id]);
    expect(contextFor(profile, run, editor, []).files.map((file) => file.path)).toContain(
      "reference.md",
    );
    claim();
    deliver("t3", { files: [{ path: "script.md", content: "Corrected" }] });
    expect(run.artifacts.map((file) => [file.taskId, file.path, file.version])).toEqual([
      ["t2", "script.md", 1],
      ["t2", "reference.md", 1],
      ["t3", "script.md", 2],
    ]);
    claim();
    plan("t1", [assignment("Reader", { goal: "Consult reference.md and summarize it." })]);
    expect(run.tasks[3]!.revisionOf).toBeUndefined();
    claim();
    expect(() =>
      deliver("t4", { files: [{ path: "reference.md", content: "Overwritten" }] }),
    ).toThrow(/owns/);
  });
  it("rejects two simultaneous leases for a finished file", () => {
    const { run, claim, plan, deliver } = kitchen();
    claim();
    plan("t1", [assignment("Writer")]);
    claim();
    deliver("t2", { files: [{ path: "script.md", content: "First" }] });
    claim();
    expect(() =>
      recruit(
        run,
        run.tasks[0]!,
        [
          assignment("Editor", { outputs: ["script.md"] }),
          assignment("Proofreader", { outputs: ["script.md"] }),
        ],
        115,
      ),
    ).toThrow(/already has an editor/);
  });
});
describe("automatic help between departments", () => {
  it("moves an available chef to another station, keeps the original handoff, and lets the manager integrate the contribution exactly once", () => {
    const { run, profile, claim, plan, deliver } = kitchen({ concurrency: 2 });
    claim();
    plan("t1", [
      assignment("Research"),
      assignment("Pricing", { criteria: ["Expenses included", "Prices break even"] }),
    ]);
    claim();
    deliver("t2", { summary: "Fresh fruit costs $4 per serving." });
    const original = run.tasks[1]!;
    const agent = run.agents[1]!;
    const before = allowance(run, run.agents[0]!);
    const [help] = claim();
    const extra = run.tasks.at(-1)!;
    expect(extra).toMatchObject({
      owner: original.owner,
      assists: "t3",
      kind: "assist",
      status: "running",
    });
    expect(run.agents).toHaveLength(3);
    expect(allowance(run, run.agents[0]!)).toMatchObject({
      calls: before.calls - 1,
      agents: before.agents,
      slots: 0,
    });
    expect(allowance(run, agent).slots).toBe(0);
    expect(claim()).toEqual([]);
    expect(run.events.filter((item) => item.type === "assisting")).toHaveLength(1);
    deliver("t3");
    expect(claim()).toEqual([]);
    const advice = { advice: "At $4 per serving plus $2 overhead, the minimum price is $6." };
    settle(profile, run, help!, advice, 115);
    settle(profile, run, help!, advice, 116);
    expect(original).toMatchObject({
      status: "completed",
      summary: "Fresh fruit costs $4 per serving.",
    });
    expect(
      run.messages.filter((message) => message.kind === "reply").map((message) => message.to),
    ).toEqual([run.agents[2]!.id, run.agents[0]!.id]);
    expect(contextFor(profile, run, run.tasks[0]!, []).messages.at(-1)?.text).toContain("$6");
    expect(claim().map((ticket) => ticket.taskId)).toEqual(["t1"]);
    expect(() => validateGraph(run)).not.toThrow();
  });

  it("does not sacrifice primary work, review or the last calls on optional assistance", () => {
    const { run, claim, plan, deliver } = kitchen({ maxCalls: 5, concurrency: 2 });
    claim();
    plan("t1", [assignment("Writer"), assignment("Editor", { criteria: ["Clear", "Factual"] })]);
    claim();
    deliver("t2");
    expect(claim()).toEqual([]);
    deliver("t3");
    expect(claim()[0]?.taskId).toBe("t1");
    deliver("t1");
    expect(claim()[0]?.taskId).toBe("t4");
    expect(run.tasks.at(-1)?.kind).toBe("review");
  });

  it("protects a nested team's remaining assignments and integration when the kitchen has spare calls", () => {
    const { run, claim, plan, deliver } = kitchen({ maxCalls: 12, concurrency: 3 });
    claim();
    plan("t1", [assignment("Lead", { canDelegate: true }), assignment("Writer")]);
    claim();
    plan("t2", [
      assignment("Designer", { criteria: ["Readable", "Accessible"] }),
      assignment("Printer", { dependsOn: ["Designer"] }),
    ]);
    claim();
    deliver("t3");
    expect(allowance(run, run.agents[1]!).calls).toBe(3);
    expect(claim()).toEqual([]);
    deliver("t4");
    expect(claim()[0]?.taskId).toBe("t5");
    deliver("t5");
    expect(claim()[0]?.taskId).toBe("t2");
  });

  it("answers a fresh request after a handoff without repeating the previous check", () => {
    const { run, profile, claim, plan, deliver } = kitchen({ concurrency: 2 });
    claim();
    plan("t1", [assignment("Supplier"), assignment("Writer", { criteria: ["Clear", "Accurate"] })]);
    claim();
    deliver("t2");
    const [check] = claim();
    settle(profile, run, check!, { advice: "Specify the unit price." }, 112);
    expect(claim()).toEqual([]);
    deliver("t3", {
      action: "tools",
      tools: [{ tool: "calculate", input: "test arithmetic fixture" }],
      messages: [{ to: "t2", kind: "help", text: "Check the tax rate." }],
    });
    const next = claimReady(run, profile, candidates, 112, 2);
    expect(next.map((item) => item.taskId)).toEqual(["t3", "t5"]);
    expect(run.tasks.at(-1)?.goal).toContain("Check the tax rate.");
    settle(profile, run, next[1]!, { advice: "Apply the local rate." }, 112);
    expect(claim()).toEqual([]);
  });

  it("releases an interrupted visitor and lets the lead integrate without a stale reply", () => {
    const { run, profile, claim, plan, deliver } = kitchen({ concurrency: 2 });
    claim();
    plan("t1", [assignment("Writer", { criteria: ["Clear", "Accurate"] })]);
    claim();
    const roster = { released: new Map([["visitor", null]]), busy: new Set<string>() };
    const [visitor] = claimReady(run, profile, candidates, 113, 1, roster);
    deliver("t2");
    recover(run, 115);
    settle(profile, run, visitor!, { advice: "Late reply." }, 116);
    expect(run.tasks.at(-1)?.status).toBe("cancelled");
    expect(run.messages.some((message) => message.kind === "reply")).toBe(false);
    expect(claimReady(run, profile, candidates, 117, 2, roster).map((item) => item.taskId)).toEqual(
      ["t1"],
    );
  });

  it("shares a finished chef only with projects that actually overlapped its shift", () => {
    const { run, profile, claim, plan } = kitchen({ concurrency: 2 });
    claim();
    plan("t1", [assignment("Writer", { criteria: ["Clear", "Accurate"] })]);
    claim();
    const released = new Map<string, number | null>([["past", run.createdAt - 1]]);
    const roster = { released, busy: new Set<string>() };
    expect(claimReady(run, profile, candidates, 113, 1, roster)).toHaveLength(0);
    released.set("overlap", run.createdAt);
    expect(claimReady(run, profile, candidates, 114, 1, roster)).toHaveLength(1);
    expect(run.agents.at(-1)?.chefKey).toBe("overlap");
  });

  it("accepts help requests from another station, confines helpers to replies, and recovers from a failed helper", () => {
    const { run, claim, plan, deliver } = kitchen({ concurrency: 2 });
    claim();
    plan("t1", [assignment("Supplier"), assignment("Writer")]);
    claim();
    deliver("t2");
    deliver("t3", {
      action: "tools",
      tools: [{ tool: "calculate", input: "test arithmetic fixture" }],
      messages: [{ to: "t2", kind: "help", text: "Check the price per tray." }],
    });
    const tickets = claim();
    const helper = tickets.find((ticket) => ticket.taskId !== "t3")!;
    expect(run.tasks.at(-1)?.goal).toContain("Check the price per tray.");
    expect(() =>
      checkDecision(
        run,
        run.tasks.at(-1)!,
        answer({ files: [{ path: "outside.txt", content: "forbidden" }] }),
      ),
    ).toThrow(/findings/);
    expect(run.artifacts).toHaveLength(0);
    reject(run, helper, 120, "No connection.", "error");
    deliver("t3");
    expect(claim().map((ticket) => ticket.taskId)).toEqual(["t1"]);
    expect(run.tasks.at(-1)?.status).toBe("failed");
  });
});
