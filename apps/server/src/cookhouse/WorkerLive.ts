import { CookhouseError, type ProjectId, type TextGenerationError } from "@t3tools/contracts";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import {
  SUBSCRIPTION_MODEL_UNAVAILABLE,
  SUBSCRIPTION_LIMIT,
} from "../textGeneration/subscription.ts";
import * as CookhouseProviders from "./provider/CookhouseProviders.ts";
import { Assistance, Decision, Verdict, promptFor } from "./protocol.ts";
import { validClaim } from "./scheduler.ts";
import { checkDecision } from "./settlement.ts";
import * as Tools from "./Tools.ts";
import * as Research from "./research/Research.ts";
import * as Verification from "./verification/Verification.ts";
import { assembleDelivery } from "./verification/delivery.ts";
import * as Worker from "./Worker.ts";

const isKitchenError = Schema.is(CookhouseError);
function providerFailure(error: TextGenerationError) {
  // Provider messages can contain prompts, file paths, credentials or raw model output.
  const detail = error.detail;
  let message = "The provider could not complete this assignment. Try another available model.";
  if (detail === SUBSCRIPTION_MODEL_UNAVAILABLE || detail === SUBSCRIPTION_LIMIT) message = detail;
  else if (/unauthorized|sign in|log in|authentication|credentials|login required/i.test(detail))
    message = "Sign in to this provider in Settings or choose another subscription.";
  else if (/timed out|timeout/i.test(detail))
    message = "The model took too long. Return a smaller response or split the work.";
  else if (/schema|json|decode|parse/i.test(detail))
    message =
      "The model’s answer did not match the required structure. Return only the requested object.";
  else if (/context|too long|token limit/i.test(detail))
    message =
      "The input exceeded the available context. Reduce the amount of material in this handoff.";
  return new Worker.WorkError({ kind: "error", message });
}

const make = Effect.gen(function* () {
  const runner = yield* CookhouseProviders.CookhouseProviders;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const tools = yield* Tools.Tools;
  const verification = yield* Verification.Verification;
  const digest = yield* Digest.Digest;
  const models = Effect.fn("CookhouseWorker.models")(
    function* (projectId: ProjectId) {
      const project = yield* projects.get(projectId);
      if (project._tag === "None" || project.value.archivedAt !== null) return [];
      return yield* runner.list(projectId);
    },
    Effect.orElseSucceed(() => []),
  );

  const execute = Effect.fn("CookhouseWorker.execute")(function* (
    work: Worker.Work,
  ): Effect.fn.Return<Worker.CompletedWork, Worker.WorkError> {
    const { run, claim, profile, content } = work;
    const current = validClaim(run, claim);
    if (!current)
      return yield* new Worker.WorkError({
        kind: "rejected",
        message: "This assignment is no longer active.",
      });
    const { task } = current;
    const prompt = promptFor(profile, run, task, content);
    const input = { projectId: run.projectId, modelSelection: claim.selection, prompt };
    if (task.kind === "assist") {
      const help = yield* runner
        .generate({ ...input, outputSchema: Assistance })
        .pipe(Effect.mapError(providerFailure));
      return {
        result: { advice: help.value.advice },
        tokens: help.tokens,
        costMicros: help.costMicros,
      };
    }
    if (task.kind === "review") {
      const reviewed = yield* runner
        .generate({ ...input, outputSchema: Verdict })
        .pipe(Effect.mapError(providerFailure));
      return {
        result: { verdict: reviewed.value },
        tokens: reviewed.tokens,
        costMicros: reviewed.costMicros,
      };
    }
    const reply = yield* runner
      .generate({ ...input, outputSchema: Decision })
      .pipe(Effect.mapError(providerFailure));
    const decision = reply.value;
    const usage = { tokens: reply.tokens, costMicros: reply.costMicros };
    const invalid = (message: string) =>
      new Worker.WorkError({ kind: "rejected", message, ...usage });
    yield* Effect.try({
      try: () => checkDecision(run, task, decision),
      catch: (error) => invalid(isKitchenError(error) ? error.message : "Invalid handoff."),
    });
    const researched = yield* tools
      .execute(run, task, decision.tools, content)
      .pipe(Effect.mapError((error) => invalid(error.message)));
    const batch =
      decision.action === "deliver"
        ? yield* Effect.try({
            try: () => assembleDelivery(run, task, decision, content),
            catch: (error) =>
              invalid(isKitchenError(error) ? error.message : "Could not assemble the delivery."),
          })
        : null;
    const results = batch?.files.length
      ? yield* verification
          .verify(batch)
          .pipe(
            Effect.mapError((error) =>
              error.kind === "unavailable"
                ? new Worker.WorkError({ kind: "unavailable", message: error.message, ...usage })
                : invalid(error.message),
            ),
          )
      : [];
    const unchecked = results.find((item) => !item.checks.length);
    if (unchecked)
      return yield* invalid(
        `No checks are available for ${unchecked.path}. Use Markdown, plain text (.txt), CSV, JSON, SVG or a self-contained HTML page with interactions to check.`,
      );
    const files = yield* Effect.forEach(decision.files, (file) =>
      digest.digestHex(Digest.sha256, new TextEncoder().encode(file.content)).pipe(
        Effect.map((hash) => ({
          ...file,
          digest: hash,
          checks: results.find((item) => item.path === file.path)?.checks ?? [],
          ...(batch?.recipes.has(file.path) && { browserChecks: batch.recipes.get(file.path)! }),
        })),
      ),
    );
    return { result: { decision, files, ...researched, integration: results }, ...usage };
  });
  return Worker.Worker.of({
    models,
    execute,
    modelChanges: registry.streamChanges.pipe(Stream.map(() => undefined)),
  });
});
export const layer = Layer.effect(Worker.Worker, make).pipe(
  Layer.provide(Layer.mergeAll(Tools.layer, Verification.layer, CookhouseProviders.layer)),
  Layer.provide(Research.layer),
);
