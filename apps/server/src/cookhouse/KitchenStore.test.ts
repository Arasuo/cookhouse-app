import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProjectId, ProviderInstanceId, type CookhouseCandidate } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import migration from "../persistence/Migrations/137_Cookhouse.ts";
import { recover } from "./domain.ts";
import * as KitchenStore from "./KitchenStore.ts";
import { claimReady, reject } from "./scheduler.ts";

const projectId = ProjectId.make("project");
const start = {
  action: "start",
  projectId,
  requestId: "request-1",
  idea: "A useful plan.",
} as const;
const provider: CookhouseCandidate = {
  provider: "Test",
  model: "model",
  instanceId: ProviderInstanceId.make("one"),
  label: "Test",
  available: true,
  reason: null,
  rank: 1,
  isDefault: true,
  contextWindow: null,
};
function database(filename: string, create: boolean) {
  return KitchenStore.layer.pipe(
    Layer.provide(create ? Layer.effectDiscard(migration) : Layer.empty),
    Layer.provide(NodeSqliteClient.layer({ filename })),
    Layer.provide(NodeCrypto.layer),
  );
}
const view = Effect.fn("view")(function* (store: KitchenStore.KitchenStore["Service"]) {
  return Option.getOrThrow(yield* store.watch({ projectId }).pipe(Stream.runHead));
});

it.effect("learns measured failures exactly once when the last retry fails", () =>
  Effect.gen(function* () {
    const store = yield* KitchenStore.KitchenStore;
    const objectiveId = (yield* store.command(start)).objectiveId!;
    for (let i = 0; i < 2; i++) {
      yield* store.update(projectId, objectiveId, (run, profile, at) => {
        const [claim] = claimReady(run, profile, [provider], at, 1);
        reject(run, claim!, at + 35, "Same provider failure", "error");
        return { value: true };
      });
      if (i === 0) expect((yield* view(store)).profile.performance).toHaveLength(0);
    }
    yield* store.update(projectId, objectiveId, () => ({ value: true }));
    expect((yield* view(store)).run?.status).toBe("failed");
    yield* store.command({ ...start, requestId: "another-idea" });
    expect((yield* view(store)).profile.performance).toMatchObject([
      {
        category: "coordinate",
        failures: 2,
        successes: 0,
        durationMs: 70,
        costMicros: null,
        tokens: null,
      },
    ]);
  }).pipe(Effect.provide(database(":memory:", true))),
);

it.effect(
  "deduplicates concurrent commands, serializes competing claims and never reuses an id for a changed request",
  () =>
    Effect.gen(function* () {
      const store = yield* KitchenStore.KitchenStore;
      const receipts = yield* Effect.all([store.command(start), store.command(start)], {
        concurrency: "unbounded",
      });
      expect(receipts[0]).toEqual(receipts[1]);
      const objectiveId = receipts[0].objectiveId!;
      const collision = yield* Effect.flip(store.command({ ...start, idea: "Not the same." }));
      expect(collision.message).toMatch(/different action/);
      const claims = yield* Effect.all(
        Array.from({ length: 8 }, () =>
          store.update(projectId, objectiveId, (run, profile, at) => {
            const leases = claimReady(run, profile, [provider], at, 4);
            return leases.length ? { value: leases } : undefined;
          }),
        ),
        { concurrency: "unbounded" },
      );
      expect(claims.flatMap((item) => item ?? [])).toHaveLength(1);
      const current = yield* view(store);
      expect(current.revision).toBe(2);
      expect(current.run?.events.map((event) => event.type)).toEqual(["objective", "started"]);
      expect(current.history).toHaveLength(1);
      expect(current.run?.tasks[0]?.attempts).toHaveLength(1);
      yield* Effect.flip(store.command({ ...start, requestId: "new-key" }));
    }).pipe(Effect.provide(database(":memory:", true))),
);

it.effect("commits file bodies, versions and events together and partitions them by project", () =>
  Effect.gen(function* () {
    const store = yield* KitchenStore.KitchenStore;
    const objectiveId = (yield* store.command(start)).objectiveId!;
    const upload = (body: string) =>
      store.update(projectId, objectiveId, (run, _profile, at) => {
        run.artifacts.push({
          id: "asset",
          path: "memo.md",
          version: 1,
          digest: "a".repeat(64),
          createdAt: at,
          taskId: "t1",
          author: run.agents[0]!.id,
          checks: ["Markdown"],
          bytes: body.length,
          verified: false,
        });
        return { value: true, writes: [{ id: "asset", body }] };
      });
    yield* upload("First");
    yield* Effect.flip(upload("Overwritten"));
    const first = yield* store.file({ projectId, objectiveId, artifactId: "asset" });
    expect(first.content).toBe("First");
    expect((yield* view(store)).run?.artifacts).toHaveLength(1);
    const other = ProjectId.make("other");
    yield* Effect.flip(store.file({ projectId: other, objectiveId, artifactId: "asset" }));
    yield* Effect.flip(store.delivery({ projectId, objectiveId }));
    expect(yield* store.contents(other, objectiveId)).toEqual([]);
  }).pipe(Effect.provide(database(":memory:", true))),
);

it.effect(
  "reopens a physical database, preserves the head chef and preferences, fences interrupted calls, and leaves pauses intact",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "cookhouse-restart-" });
      const filename = path.join(directory, "work.sqlite");
      const first = yield* Effect.gen(function* () {
        const store = yield* KitchenStore.KitchenStore;
        yield* store.command({
          projectId,
          action: "remember",
          requestId: "note",
          text: "Prefer plain English.",
        });
        const objectiveId = (yield* store.command(start)).objectiveId!;
        yield* store.update(projectId, objectiveId, (run, profile, at) => ({
          value: claimReady(run, profile, [provider], at, 1),
        }));
        return yield* view(store);
      }).pipe(Effect.provide(database(filename, true)));
      const objectiveId = first.run!.id;
      yield* Effect.gen(function* () {
        const store = yield* KitchenStore.KitchenStore;
        expect(yield* store.schedulable).toEqual([{ projectId, objectiveId }]);
        yield* store.update(projectId, objectiveId, (run, _profile, at) => {
          recover(run, at);
          return { value: true };
        });
        const current = yield* view(store);
        expect(current.profile.coordinatorId).toBe(first.profile.coordinatorId);
        expect(current.run?.tasks[0]?.attempts[0]?.outcome).toBe("interrupted");
        expect(current.run?.tasks[0]?.status).toBe("queued");
        yield* store.command({ action: "pause", projectId, objectiveId, requestId: "pause" });
      }).pipe(Effect.provide(database(filename, false)));
      yield* Effect.gen(function* () {
        const store = yield* KitchenStore.KitchenStore;
        expect(yield* store.schedulable).toEqual([]);
        expect((yield* view(store)).run?.status).toBe("paused");
        yield* store.command({ action: "cancel", projectId, objectiveId, requestId: "stop" });
        yield* store.command({ ...start, requestId: "next", idea: "A different goal." });
        const next = yield* view(store);
        expect(next.profile.memory[0]?.text).toBe("Prefer plain English.");
        expect(next.run?.agents[0]?.id).toBe(first.run?.agents[0]?.id);
        expect(next.run?.id).not.toBe(objectiveId);
        expect(next.history.map((item) => item.status)).toEqual(["running", "cancelled"]);
      }).pipe(Effect.provide(database(filename, false)));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
it.effect(
  "saves references atomically once, excludes bodies from snapshots and isolates project data",
  () =>
    Effect.gen(function* () {
      const store = yield* KitchenStore.KitchenStore;
      const content = "Unpublished draft about the garden";
      const command = { ...start, references: [{ name: "garden.txt", content }] };
      const first = yield* store.command(command);
      const objectiveId = first.objectiveId!;
      const details = yield* view(store);
      expect(details.run?.references).toEqual([
        { id: objectiveId + ":input1", name: "garden.txt", bytes: content.length },
      ]);
      expect(details.run?.artifacts).toHaveLength(0);
      expect(details.run?.policy.research).toBe(false);
      expect(details.profile.memory).toHaveLength(0);
      expect(yield* store.command(command)).toEqual(first);
      expect(yield* store.contents(projectId, objectiveId)).toEqual([
        { id: objectiveId + ":input1", body: content },
      ]);
      expect(yield* store.contents(ProjectId.make("other"), objectiveId)).toEqual([]);
      yield* Effect.flip(
        store.file({ projectId, objectiveId, artifactId: objectiveId + ":input1" }),
      );
      yield* Effect.flip(
        store.command({ ...command, references: [{ name: "garden.txt", content: "changed" }] }),
      );
    }).pipe(Effect.provide(database(":memory:", true))),
);

it.effect("rejects suspicious or oversized reference files before creating an objective", () =>
  Effect.gen(function* () {
    const store = yield* KitchenStore.KitchenStore;
    const doc = { name: "draft.txt", content: "Ordinary text" };
    for (const references of [
      [{ ...doc, name: "../other/draft" }],
      [doc, { ...doc, name: "DRAFT.TXT" }],
      [{ ...doc, name: ".env" }],
      [{ ...doc, content: "a\0b" }],
      [{ ...doc, content: "secret_key=abc1234567" }],
      [{ ...doc, content: "字".repeat(90000) }],
    ]) {
      yield* Effect.flip(store.command({ ...start, references }));
      expect((yield* view(store)).run).toBeNull();
    }
    yield* store.command({ ...start, references: [doc], allowWebWithReferences: true });
    expect((yield* view(store)).run?.policy.research).toBe(true);
  }).pipe(Effect.provide(database(":memory:", true))),
);
