import {
  CookhouseError,
  CookhouseProfile,
  CookhouseRun,
  ProjectId,
  canonicalJsonDigest,
  type CookhouseCommand,
  type CookhouseFile,
  type CookhouseReadInput,
  type CookhouseReceipt,
  type CookhouseRunSummary,
  type CookhouseWatchInput,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import {
  type Board,
  type Content,
  type Profile,
  type Run,
  applyCommand,
  copy,
  emptyBoard,
} from "./domain.ts";
import { latestFiles } from "./settlement.ts";
import { learn } from "./routing.ts";
import type { Roster } from "./assistance.ts";

interface Snapshot extends Board {
  history: readonly CookhouseRunSummary[];
}
interface Change<T> {
  value: T;
  writes?: readonly Content[];
}
export class KitchenStore extends Context.Service<
  KitchenStore,
  {
    readonly command: (input: CookhouseCommand) => Effect.Effect<CookhouseReceipt, CookhouseError>;
    readonly watch: (input: CookhouseWatchInput) => Stream.Stream<Snapshot, CookhouseError>;
    readonly contents: (
      projectId: ProjectId,
      objectiveId: string,
    ) => Effect.Effect<readonly Content[], CookhouseError>;
    readonly file: (input: CookhouseReadInput) => Effect.Effect<CookhouseFile, CookhouseError>;
    readonly delivery: (
      input: CookhouseWatchInput,
    ) => Effect.Effect<readonly CookhouseFile[], CookhouseError>;
    readonly schedulable: Effect.Effect<
      readonly { projectId: ProjectId; objectiveId: string }[],
      CookhouseError
    >;
    readonly roster: Effect.Effect<Roster, CookhouseError>;
    readonly update: <T>(
      projectId: ProjectId,
      objectiveId: string,
      edit: (run: Run, profile: Profile, now: number) => Change<T> | undefined,
    ) => Effect.Effect<T | undefined, CookhouseError>;
  }
>()("t3/cookhouse/KitchenStore") {}

const decodeProfile = Schema.decodeUnknownEffect(Schema.fromJsonString(CookhouseProfile));
const decodeRun = Schema.decodeUnknownEffect(Schema.fromJsonString(CookhouseRun));
const encodeProfile = Schema.encodeEffect(Schema.fromJsonString(CookhouseProfile));
const encodeRun = Schema.encodeEffect(Schema.fromJsonString(CookhouseRun));
const isKitchenError = Schema.is(CookhouseError);
const storeFailure = (error: unknown) =>
  isKitchenError(error)
    ? error
    : new CookhouseError({ message: "The kitchen could not read or save this project’s work." });
const notFound = () =>
  new CookhouseError({ message: "This objective is unavailable in the selected project." });
const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const changes = yield* PubSub.unbounded<ProjectId>();

  const load = Effect.fn("KitchenStore.load")(function* (
    projectId: ProjectId,
    objectiveId?: string,
  ) {
    const [row] = yield* sql<{
      revision: number;
      profile_json: string;
    }>`SELECT revision,profile_json
      FROM cookhouse_projects WHERE project_id=${projectId}`;
    const record = emptyBoard(projectId);
    if (row) {
      record.revision = Number(row.revision);
      record.profile = copy(yield* decodeProfile(row.profile_json));
      const [objective] = yield* sql<{ run_json: string }>`SELECT run_json FROM cookhouse_objectives
        WHERE project_id=${projectId} AND (${objectiveId ?? null} IS NULL OR objective_id=${objectiveId ?? null})
        ORDER BY created_at DESC, rowid DESC LIMIT 1`;
      if (objective) record.run = copy(yield* decodeRun(objective.run_json));
    }
    if (objectiveId && !record.run) return yield* notFound();
    return record;
  });

  const persist = Effect.fn("KitchenStore.persist")(function* (
    projectId: ProjectId,
    board: Board,
    writes: readonly Content[],
  ) {
    board.revision++;
    yield* sql`INSERT INTO cookhouse_projects (project_id,revision,profile_json)
      VALUES (${projectId},${board.revision},${yield* encodeProfile(board.profile)})
      ON CONFLICT(project_id) DO UPDATE SET revision=excluded.revision,profile_json=excluded.profile_json`;
    const run = board.run;
    if (!run) return;
    yield* sql`INSERT INTO cookhouse_objectives (objective_id,project_id,idea,status,created_at,updated_at,run_json)
      VALUES (${run.id},${projectId},${run.idea},${run.status},${run.createdAt},${run.updatedAt},${yield* encodeRun(run)})
      ON CONFLICT(objective_id) DO UPDATE SET status=excluded.status,updated_at=excluded.updated_at,run_json=excluded.run_json
      WHERE project_id=excluded.project_id`;
    for (const write of writes) {
      yield* sql`INSERT INTO cookhouse_content (objective_id,content_id,body)
        VALUES (${run.id},${write.id},${write.body})`;
    }
  });

  const command = Effect.fn("KitchenStore.command")(
    function* (input: CookhouseCommand) {
      const digest = canonicalJsonDigest(input);
      const projectId = input.projectId;
      const { receipt, changed } = yield* sql.withTransaction(
        Effect.gen(function* () {
          const [prior] = yield* sql<{
            digest: string;
            objective_id: string | null;
            revision: number;
          }>`SELECT digest,objective_id,revision
        FROM cookhouse_receipts WHERE project_id=${projectId} AND request_id=${input.requestId}`;
          if (prior) {
            if (prior.digest !== digest)
              return yield* new CookhouseError({
                message: "This request identifier already belongs to a different action.",
              });
            return {
              receipt: { objectiveId: prior.objective_id, revision: Number(prior.revision) },
              changed: false,
            };
          }
          const board = yield* load(projectId);
          const at = yield* Clock.currentTimeMillis;
          const id = yield* random.uuidV4();
          const inputs = yield* Effect.try({
            try: () => applyCommand(board, input, at, id),
            catch: storeFailure,
          });
          yield* persist(projectId, board, inputs ?? []);
          const receipt = { objectiveId: board.run?.id ?? null, revision: board.revision };
          yield* sql`INSERT INTO cookhouse_receipts (project_id,request_id,digest,objective_id,revision)
        VALUES (${projectId},${input.requestId},${digest},${receipt.objectiveId},${receipt.revision})`;
          return { receipt, changed: true };
        }),
      );
      if (changed) yield* PubSub.publish(changes, projectId);
      return receipt;
    },
    Effect.mapError(storeFailure),
    Effect.uninterruptible,
  );

  const transact = Effect.fn("KitchenStore.transact")(function* <T>(
    projectId: ProjectId,
    objectiveId: string,
    edit: (run: Run, profile: Profile, now: number) => Change<T> | undefined,
  ) {
    const change = yield* sql.withTransaction(
      Effect.gen(function* () {
        const board = yield* load(projectId, objectiveId);
        const run = board.run;
        if (!run) return yield* notFound();
        const previousStatus = run.status;
        const now = yield* Clock.currentTimeMillis;
        const result = yield* Effect.try({
          try: () => edit(run, board.profile, now),
          catch: storeFailure,
        });
        if (result) {
          // Completed deliveries learn during integration. A permanently failed objective
          // has no integration turn, but its measured failures still inform future routing.
          if (previousStatus !== "failed" && run.status === "failed") learn(board.profile, run);
          yield* persist(projectId, board, result.writes ?? []);
        }
        return result;
      }),
    );
    if (change) yield* PubSub.publish(changes, projectId);
    return change?.value;
  });

  const snapshot = Effect.fn("KitchenStore.snapshot")(
    function* (input: CookhouseWatchInput) {
      const board = yield* load(input.projectId, input.objectiveId);
      const history = yield* sql<{
        objective_id: string;
        idea: string;
        status: CookhouseRunSummary["status"];
        created_at: number;
        updated_at: number;
      }>`
      SELECT objective_id,idea,status,created_at,updated_at FROM cookhouse_objectives
      WHERE project_id=${input.projectId} ORDER BY created_at DESC, rowid DESC LIMIT 80`;
      return {
        ...board,
        history: history.map((row) => ({
          id: row.objective_id,
          idea: row.idea.slice(0, 300),
          status: row.status,
          createdAt: Number(row.created_at),
          updatedAt: Number(row.updated_at),
        })),
      };
    },
    sql.withTransaction,
    Effect.mapError(storeFailure),
  );

  const watch = (input: CookhouseWatchInput) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const live = Stream.fromSubscription(yield* PubSub.subscribe(changes)).pipe(
          Stream.filter((id) => id === input.projectId),
        );
        return Stream.make(input.projectId).pipe(
          Stream.concat(live),
          Stream.mapEffect(() => snapshot(input)),
          Stream.changesWith((left, right) => left.revision === right.revision),
        );
      }),
    );

  const contents = Effect.fn("KitchenStore.contents")(function* (
    projectId: ProjectId,
    objectiveId: string,
  ) {
    return yield* sql<Content>`SELECT c.content_id AS id,c.body AS body
      FROM cookhouse_content c JOIN cookhouse_objectives o ON o.objective_id=c.objective_id
      WHERE o.project_id=${projectId} AND o.objective_id=${objectiveId}`;
  }, Effect.mapError(storeFailure));

  const file = Effect.fn("KitchenStore.file")(
    function* (input: CookhouseReadInput) {
      const { run } = yield* load(input.projectId, input.objectiveId);
      const artifact = run?.artifacts.find((item) => item.id === input.artifactId);
      if (!artifact) return yield* notFound();
      const [row] = yield* sql<{ body: string }>`SELECT body FROM cookhouse_content
      WHERE objective_id=${input.objectiveId} AND content_id=${input.artifactId}`;
      if (!row) return yield* notFound();
      return { artifact, content: row.body };
    },
    sql.withTransaction,
    Effect.mapError(storeFailure),
  );

  const delivery = Effect.fn("KitchenStore.delivery")(
    function* (input: CookhouseWatchInput) {
      const { run } = yield* load(input.projectId, input.objectiveId);
      if (!run || run.status !== "completed")
        return yield* new CookhouseError({ message: "Only a reviewed delivery can be exported." });
      const data = yield* contents(input.projectId, run.id);
      const files: CookhouseFile[] = [];
      for (const artifact of latestFiles(run.artifacts)) {
        const row = data.find((item) => item.id === artifact.id);
        if (!row || !artifact.verified) return yield* notFound();
        files.push({ artifact, content: row.body });
      }
      return files;
    },
    sql.withTransaction,
    Effect.mapError(storeFailure),
  );

  const schedulable = Effect.gen(function* () {
    const rows = yield* sql<{ project_id: string; objective_id: string }>`
      SELECT project_id,objective_id FROM cookhouse_objectives
      WHERE status='running' OR (status='blocked' AND json_extract(run_json,'$.waitingForProvider') IS NOT NULL)
      ORDER BY updated_at`;
    return rows.map((row) => ({
      projectId: ProjectId.make(row.project_id),
      objectiveId: row.objective_id,
    }));
  }).pipe(Effect.mapError(storeFailure));
  const roster = Effect.gen(function* () {
    // Only overlap in time matters. A project opened tomorrow must not reawaken old
    // projects. A paused shift stays reserved until cancellation or resumption.
    const rows = yield* sql<{
      key: string;
      state: string;
      kind: string;
      status: string;
      updated_at: number;
    }>`
      WITH kitchens AS (
        SELECT status, updated_at, run_json FROM cookhouse_objectives
        WHERE status IN ('running', 'paused', 'blocked')
        UNION ALL
        SELECT status, updated_at, run_json FROM cookhouse_objectives WHERE status='completed'
          AND updated_at >= (SELECT min(created_at) FROM cookhouse_objectives WHERE status='running')
      )
      SELECT person.value->>'chefKey' AS key, kitchens.status AS state, kitchens.updated_at,
        assignment.value->>'kind' AS kind, assignment.value->>'status' AS status
      FROM kitchens, json_each(run_json, '$.agents') person, json_each(run_json, '$.tasks') assignment
      WHERE person.value->>'chefKey' IS NOT NULL AND assignment.value->>'owner'=person.value->>'id'`;
    const released = new Map<string, number | null>();
    const busy = new Set<string>();
    for (const row of rows) {
      if (
        row.kind === "work" &&
        row.status === "completed" &&
        (row.state === "running" || row.state === "completed")
      )
        released.set(row.key, row.state === "completed" ? Number(row.updated_at) : null);
      if (row.kind === "assist" && (row.status === "running" || row.status === "queued"))
        busy.add(row.key);
    }
    return { released, busy };
  }).pipe(Effect.mapError(storeFailure));
  return KitchenStore.of({
    command,
    watch,
    file,
    delivery,
    schedulable,
    roster,
    contents,
    update: Effect.fn("KitchenStore.update")((projectId, id, edit) =>
      transact(projectId, id, edit).pipe(Effect.mapError(storeFailure), Effect.uninterruptible),
    ),
  });
});
export const layer = Layer.effect(KitchenStore, make);
