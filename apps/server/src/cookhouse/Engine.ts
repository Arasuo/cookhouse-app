import {
  CookhouseError,
  type CookhouseCommand,
  type CookhouseCandidate,
  type CookhouseReceipt,
  type CookhouseSnapshot,
  type CookhouseWatchInput,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as KitchenStore from "./KitchenStore.ts";
import * as Worker from "./Worker.ts";
import { type Profile, type Run, block, recover } from "./domain.ts";
import { type Claim, claimReady, reject, validClaim } from "./scheduler.ts";
import { helpDemand } from "./assistance.ts";
import { settle } from "./settlement.ts";

export class Engine extends Context.Service<
  Engine,
  {
    readonly command: (
      command: CookhouseCommand,
    ) => Effect.Effect<CookhouseReceipt, CookhouseError>;
    readonly watch: (
      input: CookhouseWatchInput,
    ) => Stream.Stream<CookhouseSnapshot, CookhouseError>;
  }
>()("t3/cookhouse/Engine") {}

const MAX_ACTIVE = 8;
interface Batch {
  profile: Profile;
  run: Run;
  claims: Claim[];
}
const workFailure = () =>
  new Worker.WorkError({
    kind: "error",
    message: "The worker ended unexpectedly. Try an alternate approach.",
  });

const make = Effect.gen(function* () {
  const store = yield* KitchenStore.KitchenStore;
  const worker = yield* Worker.Worker;
  const scope = yield* Effect.scope;
  const signals = yield* Queue.dropping<void>(1);
  const signal = Queue.offer(signals, undefined);
  const admission = yield* Semaphore.make(1);
  const active = new Map<string, { claim: Claim; fiber: Fiber.Fiber<void> }>();

  const runClaim = Effect.fn("Engine.runClaim")(function* (batch: Batch, claim: Claim) {
    const { projectId } = batch.run;
    const { objectiveId } = claim;
    const before = yield* Clock.currentTimeMillis;
    const deadline = Math.max(1, claim.deadline - before);
    const result = yield* Effect.gen(function* () {
      const content = yield* store
        .contents(projectId, objectiveId)
        .pipe(Effect.mapError(workFailure));
      return yield* worker.execute({ run: batch.run, profile: batch.profile, claim, content });
    }).pipe(
      Effect.timeoutOrElse({
        duration: deadline,
        orElse: () =>
          Effect.fail(
            new Worker.WorkError({
              kind: "error",
              message: "The assignment reached its time limit.",
            }),
          ),
      }),
      Effect.catchDefect(() => Effect.fail(workFailure())),
      Effect.result,
    );
    const usage = result._tag === "Success" ? result.success : result.failure;
    const persistFailure = (kind: Worker.WorkError["kind"], message: string) =>
      store.update(projectId, objectiveId, (run, _profile, at) => {
        const current = validClaim(run, claim);
        if (!current) return;
        current.attempt.tokens = usage.tokens ?? null;
        current.attempt.costMicros = usage.costMicros ?? null;
        if (kind === "unavailable" && current.task.kind === "coordinate") {
          current.attempt.outcome = "error";
          current.attempt.endedAt = at;
          current.attempt.detail = message;
          current.task.status = "queued";
          block(run, at, message);
        } else reject(run, claim, at, message, kind === "unavailable" ? "error" : kind);
        return { value: true };
      });
    if (result._tag === "Failure") {
      yield* persistFailure(result.failure.kind, result.failure.message);
      return;
    }
    yield* store
      .update(projectId, objectiveId, (run, profile, at) => {
        const current = validClaim(run, claim);
        if (!current) return;
        current.attempt.tokens = usage.tokens ?? null;
        current.attempt.costMicros = usage.costMicros ?? null;
        return { value: true, writes: settle(profile, run, claim, result.success.result, at) };
      })
      .pipe(Effect.catch((error) => persistFailure("rejected", error.message)));
  });

  const launch = Effect.fn("Engine.launch")(function* (batch: Batch, claim: Claim) {
    const fiber = yield* runClaim(batch, claim).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.gen(function* () {
              yield* Effect.logError("Cookhouse could not commit an assignment.").pipe(
                Effect.annotateLogs({ task: claim.taskId }),
              );
              yield* store
                .update(batch.run.projectId, claim.objectiveId, (run, _profile, at) => {
                  if (!validClaim(run, claim)) return;
                  block(
                    run,
                    at,
                    "The last handoff could not be saved. Check available storage before retrying.",
                  );
                  return { value: true };
                })
                .pipe(Effect.ignore({ log: true }));
            }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          active.delete(claim.attemptId);
        }).pipe(Effect.andThen(signal)),
      ),
      Effect.forkIn(scope),
    );
    active.set(claim.attemptId, { claim, fiber });
  });
  const pump = Effect.gen(function* () {
    const running = yield* store.schedulable;
    if (!running.length) return;
    const roster = yield* store.roster;
    type Kitchen = (typeof running)[number] & { models: readonly CookhouseCandidate[] };
    const waiting: (Kitchen & { score: number; priority: number; shifts: number })[] = [];
    const scheduleKitchen = Effect.fn("Engine.scheduleKitchen")(function* (
      kitchen: Kitchen,
      primaryOnly: boolean,
      capacity: number,
    ) {
      const { projectId, objectiveId, models } = kitchen;
      const batch = yield* store.update<Batch>(projectId, objectiveId, (run, profile, at) => {
        const firstEvent = run.events.length;
        const claims = claimReady(run, profile, models, at, capacity, primaryOnly ? null : roster);
        if (primaryOnly && run.status === "running") {
          const demand = helpDemand(run)[0];
          if (demand)
            waiting.push({
              ...kitchen,
              score: demand.score,
              priority: demand.target.priority,
              shifts: run.tasks.filter(
                (task) => task.kind === "assist" && task.status === "running",
              ).length,
            });
        }
        if (!claims.length && firstEvent === run.events.length) return;
        return { value: { profile, run, claims } };
      });
      if (!batch) return;
      for (const claim of batch.claims) {
        const task = batch.run.tasks.find((item) => item.id === claim.taskId);
        const key =
          task?.assists && batch.run.agents.find((agent) => agent.id === task.owner)?.chefKey;
        if (key) roster.busy.add(key);
        yield* launch(batch, claim);
      }
      if (
        batch.run.status === "running" &&
        batch.run.tasks.some((task) => task.status === "queued")
      )
        yield* signal;
      if (!primaryOnly && capacity === 1 && batch.claims.length && active.size < MAX_ACTIVE)
        yield* signal;
    });
    // Give primary work first access to the global pool. Only then share spare slots,
    // one shift per competing kitchen, preserving oldest-update order for equal demand.
    for (const kitchen of running) {
      if (active.size >= MAX_ACTIVE) return;
      const models = yield* worker.models(kitchen.projectId);
      yield* scheduleKitchen({ ...kitchen, models }, running.length > 1, MAX_ACTIVE - active.size);
    }
    waiting.sort((a, b) => b.score - a.score || a.shifts - b.shifts || b.priority - a.priority);
    for (const kitchen of waiting) {
      if (active.size >= MAX_ACTIVE) return;
      yield* scheduleKitchen(kitchen, false, waiting.length > 1 ? 1 : MAX_ACTIVE - active.size);
    }
  }).pipe(admission.withPermits(1));
  const schedule = Effect.gen(function* () {
    yield* Queue.take(signals);
    yield* pump.pipe(
      Effect.retry({ times: 2 }),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logError("Cookhouse could not schedule the next assignments."),
      ),
    );
  }).pipe(Effect.forever);
  for (const { projectId, objectiveId } of yield* store.schedulable) {
    yield* store.update(projectId, objectiveId, (run, _profile, at) => {
      if (!run.tasks.some((task) => task.status === "running")) return;
      recover(run, at);
      return { value: true };
    });
  }
  // Listen even when the browser is offline. A provider finishing discovery can be the
  // only event that unblocks work reconciled at boot.
  yield* worker.modelChanges.pipe(
    Stream.runForEach(() => signal),
    Effect.forkScoped,
  );
  yield* schedule.pipe(Effect.forkScoped);
  yield* signal;

  const command = Effect.fn("Engine.command")(
    function* (input: CookhouseCommand) {
      const receipt = yield* store.command(input);
      if (input.action === "pause" || input.action === "cancel" || input.action === "steer") {
        const affected = [...active.values()].filter(
          (item) => item.claim.objectiveId === input.objectiveId,
        );
        if (affected.length) {
          const current = yield* store
            .watch({ projectId: input.projectId, objectiveId: input.objectiveId })
            .pipe(Stream.runHead);
          const run = current._tag === "Some" ? current.value.run : null;
          yield* Fiber.interruptAll(
            affected
              .filter((item) => !run || !validClaim(run, item.claim))
              .map((item) => item.fiber),
          );
        }
      }
      yield* signal;
      return receipt;
    },
    admission.withPermits(1),
    Effect.uninterruptible,
  );
  return Engine.of({
    command,
    watch: (input) =>
      store.watch(input).pipe(
        Stream.zipLatestWith(
          Stream.make(undefined).pipe(
            Stream.concat(worker.modelChanges),
            Stream.mapEffect(() => worker.models(input.projectId)),
          ),
          (snapshot, providers) => ({ ...snapshot, projectId: input.projectId, providers }),
        ),
      ),
  });
});
export const layer = Layer.effect(Engine, make);
