import type { CookhouseCandidate, ProjectId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";
import type { Content, Profile, Run } from "./domain.ts";
import type { Claim } from "./scheduler.ts";
import type { TurnResult } from "./settlement.ts";

export interface Work {
  run: Run;
  profile: Profile;
  claim: Claim;
  content: readonly Content[];
}
export interface CompletedWork {
  result: TurnResult;
  tokens?: number | undefined;
  costMicros?: number | undefined;
}
export class WorkError extends Schema.TaggedError<WorkError>()("WorkError", {
  kind: Schema.Literals(["error", "rejected", "unavailable"]),
  message: Schema.String,
  tokens: Schema.optional(Schema.Number),
  costMicros: Schema.optional(Schema.Number),
}) {}
export class Worker extends Context.Service<
  Worker,
  {
    readonly models: (projectId: ProjectId) => Effect.Effect<readonly CookhouseCandidate[]>;
    readonly modelChanges: Stream.Stream<void>;
    readonly execute: (work: Work) => Effect.Effect<CompletedWork, WorkError>;
  }
>()("t3/cookhouse/Worker") {}
