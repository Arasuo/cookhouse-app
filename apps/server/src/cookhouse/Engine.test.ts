import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  DEFAULT_COOKHOUSE_POLICY,
  ProjectId,
  ProviderInstanceId,
  type CookhouseCandidate,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import migration from "../persistence/Migrations/137_Cookhouse.ts";
import * as Engine from "./Engine.ts";
import * as Worker from "./Worker.ts";
import * as KitchenStore from "./KitchenStore.ts";
import type { Decision } from "./protocol.ts";

const projectId = ProjectId.make("project");
const start = {
  action: "start",
  projectId,
  requestId: "start",
  idea: "Prepare launch assets.",
} as const;
const models: CookhouseCandidate[] = [1, 2].map((rank) => ({
  instanceId: ProviderInstanceId.make(`fixture${rank}`),
  label: `Provider ${rank}`,
  model: "synthetic",
  rank,
  provider: "Fixture",
  available: true,
  reason: null,
  isDefault: false,
  contextWindow: 64000,
}));

function testLayer(
  execute: Worker.Worker["Service"]["execute"],
  available: readonly CookhouseCandidate[] = models,
  changes: Stream.Stream<void> = Stream.never,
) {
  return Engine.layer.pipe(
    Layer.provideMerge(KitchenStore.layer),
    Layer.provide(
      Layer.succeed(
        Worker.Worker,
        Worker.Worker.of({
          models: () => Effect.succeed(available),
          modelChanges: changes,
          execute,
        }),
      ),
    ),
    Layer.provide(Layer.effectDiscard(migration)),
    Layer.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
    Layer.provide(NodeCrypto.layer),
  );
}
function completion(partial: Partial<Decision> = {}): Worker.CompletedWork {
  const decision: Decision = {
    action: "deliver",
    strategy: "independent",
    rationale: "This is a single handoff.",
    summary: "Prepared the requested assets.",
    criteria: ["Ready to publish"],
    assignments: [],
    tools: [],
    files: [],
    checks: [],
    notes: [],
    messages: [],
    ...partial,
  };
  return {
    tokens: 23,
    result: {
      decision,
      files: decision.files.map((file) => ({
        ...file,
        digest: "1".repeat(64),
        checks: ["Text is non-empty"],
      })),
      sources: [],
      toolNotes: [],
    },
  };
}
const waitFor = Effect.fn("waitFor")(function* (engine: Engine.Engine["Service"], status: string) {
  return Option.getOrThrow(
    yield* engine.watch({ projectId }).pipe(
      Stream.filter((snapshot) => snapshot.run?.status === status),
      Stream.runHead,
    ),
  );
});

it.effect(
  "advances a real SQLite-backed queue from provider failure through parallel handoffs to an independently checked file",
  () =>
    Effect.gen(function* () {
      const first = yield* Deferred.make<void>();
      const second = yield* Deferred.make<void>();
      const seen: string[] = [];
      const execute = Effect.fn("fixture.execute")(function* ({ run, claim }: Worker.Work) {
        const task = run.tasks.find((item) => item.id === claim.taskId)!;
        seen.push(task.id);
        if (task.id === "t1" && task.attempts.length === 1)
          return yield* new Worker.WorkError({ kind: "error", message: "Provider unavailable." });
        if (task.id === "t1" && run.tasks.length === 1) {
          return completion({
            action: "delegate",
            strategy: "parallel",
            assignments: ["Research", "Design", "Publication"].map((key, index) => ({
              key,
              role: key,
              goal: `Create the ${key} deliverable.`,
              skill: key,
              criteria: ["Ready"],
              outputs: ["Report"],
              priority: 5,
              dependsOn: index === 2 ? ["Research", "Design"] : [],
              canDelegate: false,
              needsResearch: false,
              replaces: "",
            })),
          });
        }
        if (task.id === "t2" || task.id === "t3") {
          yield* Deferred.succeed(task.id === "t2" ? first : second, undefined);
          yield* Deferred.await(task.id === "t2" ? second : first);
        }
        if (task.id === "t4") {
          expect(
            run.tasks.filter((member) => member.status === "completed").map((member) => member.id),
          ).toEqual(["t2", "t3"]);
          return completion({ files: [{ path: "report.md", content: "A useful result" }] });
        }
        if (task.kind === "review")
          return {
            result: {
              verdict: {
                passed: true,
                findings: [
                  {
                    criterion: "Ready to publish",
                    met: true,
                    evidence: "The report integrates design and research.",
                  },
                ],
                corrections: [],
              },
            },
          } satisfies Worker.CompletedWork;
        return completion();
      });
      yield* Effect.gen(function* () {
        const engine = yield* Engine.Engine;
        const store = yield* KitchenStore.KitchenStore;
        const receipt = yield* engine.command(start);
        const done = yield* waitFor(engine, "completed");
        expect(
          done.run?.tasks[0]?.attempts.map((item) => item.selection.instanceId).slice(0, 2),
        ).toEqual(["fixture2", "fixture1"]);
        expect(done.run?.tasks[0]?.attempts.map((item) => item.tokens)).toEqual([null, 23, 23]);
        expect(done.run?.reviews[0]?.passed).toBe(true);
        expect(seen.filter((id) => id === "t4")).toHaveLength(1);
        expect(seen.at(-1)).toBe("t5");
        const files = yield* store.delivery({ projectId, objectiveId: receipt.objectiveId! });
        expect(files[0]?.content).toBe("A useful result");
        expect(files[0]?.artifact.verified).toBe(true);
        expect(yield* store.schedulable).toEqual([]);
      }).pipe(Effect.provide(testLayer(execute)));
    }),
);

it.effect(
  "interrupts active work on pause, ignores a replayed pause after resume and propagates cancellation",
  () =>
    Effect.gen(function* () {
      const began = yield* Deferred.make<void>();
      const resumed = yield* Deferred.make<void>();
      const interrupted: string[] = [];
      const execute = Effect.fn("fixture.suspend")(function* ({ claim, run }: Worker.Work) {
        yield* Deferred.succeed(run.tasks[0]!.attempts.length === 1 ? began : resumed, undefined);
        return yield* Effect.never.pipe(
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              interrupted.push(claim.attemptId);
            }),
          ),
        );
      });
      yield* Effect.gen(function* () {
        const engine = yield* Engine.Engine;
        const objectiveId = (yield* engine.command(start)).objectiveId!;
        yield* Deferred.await(began);
        const pause = { action: "pause", projectId, requestId: "pause", objectiveId } as const;
        yield* engine.command(pause);
        expect(interrupted).toHaveLength(1);
        yield* engine.command({ ...pause, requestId: "resume", action: "resume" });
        yield* Deferred.await(resumed);
        yield* engine.command(pause);
        expect(interrupted).toHaveLength(1);
        yield* engine.command({ ...pause, requestId: "cancel", action: "cancel" });
        const cancelled = yield* waitFor(engine, "cancelled");
        expect(cancelled.run?.tasks[0]?.status).toBe("cancelled");
        expect(interrupted).toHaveLength(2);
      }).pipe(Effect.provide(testLayer(execute)));
    }),
);

it.effect("reports missing connections without spending a model call or inventing a worker", () =>
  Effect.gen(function* () {
    const engine = yield* Engine.Engine;
    yield* engine.command(start);
    const blocked = yield* waitFor(engine, "blocked");
    expect(blocked.run?.blocker).toMatch(/subscription/);
    expect(blocked.run?.agents).toHaveLength(1);
    expect(blocked.run?.tasks[0]?.attempts).toEqual([]);
  }).pipe(Effect.provide(testLayer(() => Effect.die("No provider may run"), []))),
);

it.effect("wakes a provider wait on discovery without a browser or manual retry", () =>
  Effect.gen(function* () {
    const available: CookhouseCandidate[] = [];
    const discovered = yield* Deferred.make<void>();
    const invoked = yield* Deferred.make<void>();
    const execute = Effect.fn("fixture.discovery")(function* () {
      yield* Deferred.succeed(invoked, undefined);
      return yield* Effect.never;
    });
    yield* Effect.gen(function* () {
      const engine = yield* Engine.Engine;
      yield* engine.command(start);
      const waiting = yield* waitFor(engine, "blocked");
      expect(waiting.run?.waitingForProvider).toBe("t1");
      expect(waiting.run?.tasks[0]?.attempts).toHaveLength(0);
      available.push(...models);
      yield* Deferred.succeed(discovered, undefined);
      yield* Deferred.await(invoked);
      const running = yield* waitFor(engine, "running");
      expect(running.run?.waitingForProvider).toBeUndefined();
      expect(running.run?.tasks[0]?.attempts).toHaveLength(1);
      expect(running.run?.events.filter((event) => event.type === "resumed")).toHaveLength(1);
      yield* engine.command({
        action: "cancel",
        projectId,
        requestId: "finish",
        objectiveId: running.run!.id,
      });
    }).pipe(
      Effect.provide(testLayer(execute, available, Stream.fromEffect(Deferred.await(discovered)))),
    );
  }),
);
it.effect(
  "lends a released chef between active kitchens under a new message-only identity, without sharing private work",
  () =>
    Effect.gen(function* () {
      const destination = ProjectId.make("receiving-team");
      const working = yield* Deferred.make<void>();
      const visiting = yield* Deferred.make<Worker.Work>();
      const finishHelp = yield* Deferred.make<void>();
      const execute = Effect.fn("fixture.crossProject")(function* (work: Worker.Work) {
        const { run, claim } = work;
        const author = run.projectId === projectId;
        const task = run.tasks.find((item) => item.id === claim.taskId)!;
        if (task.kind === "coordinate" && task.attempts.length === 1)
          return completion({
            action: "delegate",
            strategy: "specialist",
            assignments: [
              {
                key: "plan",
                skill: "writing",
                role: author ? "Private customer lead" : "Editor",
                goal: author ? "Write private account notes" : "Draft the menu",
                criteria: author ? ["Accurate"] : ["Accurate", "Complete"],
                outputs: ["text"],
                canDelegate: false,
                needsResearch: false,
                priority: 5,
                dependsOn: [],
                replaces: "",
              },
            ],
          });
        if (task.kind === "assist") {
          yield* Deferred.succeed(visiting, work);
          yield* Deferred.await(finishHelp);
          return { result: { advice: "Clarify the portion size." } } satisfies Worker.CompletedWork;
        }
        if (task.kind === "work") {
          if (author) {
            yield* Deferred.await(working);
            return completion({
              summary: "Private account details",
              files: [{ path: "private.txt", content: "Private customer note" }],
            });
          }
          yield* Deferred.succeed(working, undefined);
        }
        return yield* Effect.never;
      });
      yield* Effect.gen(function* () {
        const engine = yield* Engine.Engine;
        const store = yield* KitchenStore.KitchenStore;
        const first = yield* engine.command(start);
        const second = yield* engine.command({
          ...start,
          projectId: destination,
          idea: "Plan a menu.",
        });
        const shift = yield* Deferred.await(visiting);
        const origin = Option.getOrThrow(yield* engine.watch({ projectId }).pipe(Stream.runHead));
        const original = origin.run!.agents[1]!;
        const visitor = shift.run.agents.find((agent) => agent.chefKey === original.chefKey)!;
        expect(visitor.id).not.toBe(original.id);
        expect(visitor.permissions).toEqual(["message"]);
        expect(visitor.limits).toMatchObject({ calls: 1, agents: 1, depth: 0 });
        expect(shift.run.projectId).toBe(destination);
        expect(JSON.stringify(shift)).not.toContain("Private");
        expect((yield* store.roster).busy.has(visitor.chefKey!)).toBe(true);
        yield* Deferred.succeed(finishHelp, undefined);
        const snapshot = Option.getOrThrow(
          yield* engine.watch({ projectId: destination }).pipe(
            Stream.filter(
              (value) => value.run?.messages.some((message) => message.kind === "reply") ?? false,
            ),
            Stream.runHead,
          ),
        );
        expect(snapshot.run?.messages.at(-1)?.text).toContain("portion size");
        expect((yield* store.roster).busy.size).toBe(0);
        for (const [target, objectiveId] of [
          [projectId, first.objectiveId!],
          [destination, second.objectiveId!],
        ] as const) {
          yield* engine.command({
            action: "cancel",
            projectId: target,
            requestId: "stop",
            objectiveId,
          });
        }
      }).pipe(Effect.provide(testLayer(execute)));
    }),
);

it.effect(
  "shares spare chefs across competing kitchens, then reuses their released slots after cancellation and handoff",
  () =>
    Effect.gen(function* () {
      const urgent = ProjectId.make("urgent");
      const donor = ProjectId.make("donor");
      const started = yield* Queue.unbounded<ProjectId>();
      const shifts = yield* Queue.unbounded<{
        project: ProjectId;
        key: string;
        owner: string;
        target: string;
      }>();
      const finishOne = yield* Deferred.make<void>();
      const interrupted: string[] = [];
      const execute = Effect.fn("fixture.share")(function* ({ run, claim }: Worker.Work) {
        const task = run.tasks.find((item) => item.id === claim.taskId)!;
        const project = run.projectId;
        if (task.kind === "coordinate" && task.attempts.length === 1) {
          const keys =
            project === donor ? ["A", "B"] : project === urgent ? ["C", "G"] : ["D", "E", "F"];
          return completion({
            action: "delegate",
            strategy: "parallel",
            assignments: keys.map((key) => ({
              key,
              role: key,
              skill: "editing",
              goal: `Edit section ${key}`,
              criteria: project === donor ? ["Clear"] : ["Clear", "Complete"],
              outputs: ["Text"],
              canDelegate: false,
              needsResearch: false,
              priority: project === urgent ? 10 : 5,
              dependsOn: [],
              replaces: "",
            })),
          });
        }
        if (project === donor) {
          if (task.kind !== "review") return completion();
          return {
            result: {
              verdict: {
                passed: true,
                findings: [
                  { criterion: "Ready to publish", met: true, evidence: "Both sections edited." },
                ],
                corrections: [],
              },
            },
          };
        }
        if (task.kind === "work") {
          yield* Queue.offer(started, project);
        }
        if (task.kind === "assist") {
          const key = run.agents.find((agent) => agent.id === task.owner)!.chefKey!;
          yield* Queue.offer(shifts, { project, key, owner: task.owner, target: task.assists! });
          if (project === urgent)
            return yield* Effect.never.pipe(
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  interrupted.push(key);
                }),
              ),
            );
          if (task.assists === "t2") {
            yield* Deferred.await(finishOne);
            return { result: { advice: "Include section references." } };
          }
        }
        return yield* Effect.never;
      });
      yield* Effect.gen(function* () {
        const engine = yield* Engine.Engine;
        const store = yield* KitchenStore.KitchenStore;
        const policy = { ...DEFAULT_COOKHOUSE_POLICY, concurrency: 5 };
        const main = yield* engine.command({ ...start, policy });
        yield* Queue.takeN(started, 3);
        const other = yield* engine.command({ ...start, projectId: urgent, policy });
        yield* Queue.takeN(started, 2);
        yield* engine.command({ ...start, projectId: donor, policy });
        const first = yield* Queue.take(shifts);
        const second = yield* Queue.take(shifts);
        expect(first.project).toBe(urgent);
        expect(second.project).toBe(projectId);
        expect(first.key).not.toBe(second.key);
        yield* engine.watch({ projectId: donor }).pipe(
          Stream.filter((value) => value.run?.status === "completed"),
          Stream.runHead,
        );
        expect((yield* store.roster).busy).toEqual(new Set([first.key, second.key]));
        yield* engine.command({
          action: "cancel",
          projectId: urgent,
          objectiveId: other.objectiveId!,
          requestId: "stop",
        });
        expect(interrupted).toEqual([first.key]);
        const third = yield* Queue.take(shifts);
        expect(third).toMatchObject({ project: projectId, key: first.key, target: "t3" });
        yield* Deferred.succeed(finishOne, undefined);
        const fourth = yield* Queue.take(shifts);
        expect(fourth).toMatchObject({ project: projectId, key: second.key, target: "t4" });
        expect(fourth.owner).not.toBe(second.owner);
        yield* engine.command({
          action: "cancel",
          projectId,
          objectiveId: main.objectiveId!,
          requestId: "stop",
        });
        expect((yield* store.roster).busy.size).toBe(0);
      }).pipe(Effect.provide(testLayer(execute)));
    }),
);
