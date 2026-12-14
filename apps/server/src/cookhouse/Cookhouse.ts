import {
  CookhouseError,
  type CookhouseCatalogInput,
  type CookhouseCatalog,
  type CookhouseCommand,
  type CookhouseExportInput,
  type CookhouseExportResult,
  type CookhouseFile,
  type CookhouseReadInput,
  type CookhouseReceipt,
  type CookhouseSnapshot,
  type CookhouseWatchInput,
  type ProjectId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as Engine from "./Engine.ts";
import * as Resources from "./Resources.ts";
import * as KitchenStore from "./KitchenStore.ts";
import * as WorkerLive from "./WorkerLive.ts";
import * as KitchenExport from "./export/KitchenExport.ts";
import * as Verification from "./verification/Verification.ts";

export class Cookhouse extends Context.Service<
  Cookhouse,
  {
    readonly catalog: (
      input: CookhouseCatalogInput,
    ) => Effect.Effect<CookhouseCatalog, CookhouseError>;
    readonly command: (input: CookhouseCommand) => Effect.Effect<CookhouseReceipt, CookhouseError>;
    readonly watch: (
      input: CookhouseWatchInput,
    ) => Stream.Stream<CookhouseSnapshot, CookhouseError>;
    readonly file: (input: CookhouseReadInput) => Effect.Effect<CookhouseFile, CookhouseError>;
    readonly download: (
      input: CookhouseExportInput,
    ) => Effect.Effect<readonly CookhouseFile[], CookhouseError>;
    readonly print: (
      input: CookhouseReadInput,
    ) => Effect.Effect<{ readonly data: Uint8Array; readonly pages: number }, CookhouseError>;
    readonly publish: (
      input: CookhouseExportInput,
    ) => Effect.Effect<CookhouseExportResult, CookhouseError>;
  }
>()("t3/cookhouse/Cookhouse") {}

const make = Effect.gen(function* () {
  const projects = yield* ProjectStore.ProjectStoreV2;
  const resources = yield* Resources.Resources;
  const store = yield* KitchenStore.KitchenStore;
  const engine = yield* Engine.Engine;
  const exporter = yield* KitchenExport.KitchenExport;
  const verification = yield* Verification.Verification;
  const digest = yield* Digest.Digest;
  const project = Effect.fn("Cookhouse.project")(function* (id: ProjectId, write = false) {
    const found = yield* Effect.result(projects.get(id));
    if (found._tag === "Failure" || found.success._tag === "None")
      return yield* new CookhouseError({ message: "This project is unavailable." });
    const row = found.success.value;
    if (write && row.archivedAt !== null)
      return yield* new CookhouseError({ message: "Restore the archived project to continue." });
    return row;
  });
  const checkFile = Effect.fn("Cookhouse.checkFile")(function* (file: CookhouseFile) {
    const actual = yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(file.content));
    if (actual !== file.artifact.digest)
      return yield* new CookhouseError({
        message: "The saved file has changed since it was checked. The original is unavailable.",
      });
    return file;
  });
  const reviewed = Effect.fn("Cookhouse.reviewed")(function* (input: CookhouseExportInput) {
    const batch = yield* store.delivery(input);
    if (!batch.length)
      return yield* new CookhouseError({ message: "There are no files in this delivery." });
    for (const file of batch) yield* checkFile(file);
    return batch;
  });
  return Cookhouse.of({
    catalog: Effect.fn("Cookhouse.catalog")(function* (input) {
      yield* project(input.projectId, true);
      return yield* resources.catalog(input);
    }),
    command: Effect.fn("Cookhouse.command")(function* (input) {
      yield* project(input.projectId, input.action !== "cancel" && input.action !== "pause");
      return yield* engine.command(input);
    }),
    watch: (input) =>
      Stream.unwrap(project(input.projectId).pipe(Effect.map(() => engine.watch(input)))),
    file: Effect.fn("Cookhouse.file")(function* (input) {
      yield* project(input.projectId);
      return yield* checkFile(yield* store.file(input));
    }),
    download: Effect.fn("Cookhouse.download")(function* (input) {
      yield* project(input.projectId);
      return yield* reviewed(input);
    }),
    print: Effect.fn("Cookhouse.print")(function* (input) {
      yield* project(input.projectId);
      const batch = yield* reviewed(input);
      const item = batch.find((entry) => entry.artifact.id === input.artifactId);
      if (!item)
        return yield* new CookhouseError({ message: "Only a reviewed file can be printed." });
      const files = new Map(batch.map(({ artifact, content }) => [artifact.path, content]));
      return yield* verification
        .print(files, item.artifact.path)
        .pipe(Effect.mapError((error) => new CookhouseError({ message: error.message })));
    }),
    publish: Effect.fn("Cookhouse.publish")(function* (input) {
      const { workspaceRoot } = yield* project(input.projectId, true);
      const batch = yield* reviewed(input);
      const files = batch.map(({ artifact, content }) => ({ path: artifact.path, content }));
      const result = yield* Effect.result(exporter.publish({ ...input, workspaceRoot, files }));
      if (result._tag === "Failure")
        return yield* new CookhouseError({ message: result.failure.message });
      return result.success;
    }),
  });
});
export const layer = Layer.effect(Cookhouse, make).pipe(
  Layer.provide(Layer.mergeAll(Engine.layer, KitchenExport.layer, Verification.layer)),
  Layer.provide(WorkerLive.layer),
  Layer.provide(Resources.layer),
  Layer.provide(KitchenStore.layer),
);
