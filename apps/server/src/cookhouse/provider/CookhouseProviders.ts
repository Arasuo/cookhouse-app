import {
  type ModelSelection,
  type ProjectId,
  ProviderDriverKind,
  type ServerProvider,
  TextGenerationError,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ModelCatalog from "@t3tools/provider-core/server/ModelCatalog";
import type { StructuredGenerationResult } from "@t3tools/provider-core/server/textGeneration";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  BUNDLED_CLAUDE_MODEL_CATALOG,
  resolveClaudeModelCatalog,
} from "../../provider/ClaudeModelCatalog.ts";
import * as ProviderInstallationGate from "../../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import {
  SUBSCRIPTION_MODEL_UNAVAILABLE,
  SUBSCRIPTION_LIMIT,
} from "../../textGeneration/subscription.ts";
import {
  candidate,
  type Candidate,
  modelReason,
  providerReason,
  validSelection,
} from "./candidates.ts";

export type { Candidate } from "./candidates.ts";

const isTextGenerationError = Schema.is(TextGenerationError);

interface GenerateInput<S extends Schema.Top> {
  readonly projectId: ProjectId;
  readonly modelSelection: ModelSelection;
  readonly prompt: string;
  readonly outputSchema: S;
}

export class CookhouseProviders extends Context.Service<
  CookhouseProviders,
  {
    readonly list: (
      projectId: ProjectId,
    ) => Effect.Effect<readonly Candidate[], TextGenerationError>;
    readonly generate: <S extends Schema.Top>(
      input: GenerateInput<S>,
    ) => Effect.Effect<StructuredGenerationResult<S>, TextGenerationError, S["DecodingServices"]>;
  }
>()("t3/cookhouse/provider/CookhouseProviders") {}

const failure = (detail: string) =>
  new TextGenerationError({ operation: "generateStructured", detail });
const changed = () =>
  failure("The selected provider has changed. Refresh providers and try again.");
const changingLogin = "Sign-in is changing. Wait for it to finish and refresh this provider.";
const updateRequired = "Update this provider's CLI to use the selected model.";

const make = Effect.gen(function* () {
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const gate = yield* ProviderInstallationGate.ProviderInstallationGate;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const files = yield* FileSystem.FileSystem;
  const models = yield* Effect.serviceOption(ModelCatalog.ModelCatalog);
  const catalog = Option.isSome(models)
    ? models.value
        .current(ProviderDriverKind.make("claudeAgent"))
        .pipe(Effect.map(resolveClaudeModelCatalog))
    : Effect.succeed(BUNDLED_CLAUDE_MODEL_CATALOG);
  const settings = serverSettings.getSettings.pipe(
    Effect.mapError(() =>
      failure("Unable to read provider settings. Check the server configuration."),
    ),
  );

  const list = Effect.fn("CookhouseProviders.list")(function* (projectId: ProjectId) {
    const [config, claude, instances, unavailable, now] = yield* Effect.all([
      settings,
      catalog,
      registry.listInstances,
      registry.listUnavailable,
      Clock.currentTimeMillis,
    ]);
    const result: Candidate[] = [];
    const append = (snapshot: ServerProvider, instance?: ProviderInstance, changing?: boolean) => {
      const reason =
        providerReason(config, projectId, snapshot, instance) ?? (changing ? changingLogin : null);
      for (const model of snapshot.models) {
        result.push(
          candidate(snapshot, model, claude, reason ?? modelReason(snapshot, model, claude, now)),
        );
      }
      for (const model of snapshot.updateRequiredModels ?? []) {
        if (snapshot.models.some((current) => current.slug === model.slug)) continue;
        result.push(
          candidate(
            snapshot,
            { ...model, isCustom: false, capabilities: null },
            claude,
            reason ?? updateRequired,
          ),
        );
      }
    };
    for (const instance of instances) {
      append(
        yield* instance.snapshot.getSnapshot,
        instance,
        yield* instance.auth?.isChangingCredentials ?? Effect.succeed(false),
      );
    }
    for (const snapshot of unavailable) append(snapshot);
    return result;
  });

  const execute = Effect.fn("CookhouseProviders.execute")(function* <S extends Schema.Top>({
    projectId,
    modelSelection,
    prompt,
    outputSchema,
  }: GenerateInput<S>) {
    const { instanceId } = modelSelection;
    const instance = yield* registry.getInstance(instanceId);
    if (!instance) return yield* changed();
    const [config, snapshot, claude, now] = yield* Effect.all([
      settings,
      instance.snapshot.getSnapshot,
      catalog,
      Clock.currentTimeMillis,
    ]);
    const reason = providerReason(config, projectId, snapshot, instance);
    if (reason) return yield* failure(reason);
    if (yield* instance.auth?.isChangingCredentials ?? Effect.succeed(false))
      return yield* failure(changingLogin);
    const model = snapshot.models.find((entry) => entry.slug === modelSelection.model);
    if (!model) {
      return yield* failure(
        snapshot.updateRequiredModels?.some((entry) => entry.slug === modelSelection.model)
          ? updateRequired
          : "The selected model is no longer listed. Refresh the provider and select a model.",
      );
    }
    const unavailable = modelReason(snapshot, model, claude, now);
    if (unavailable) return yield* failure(unavailable);
    if (!validSelection(snapshot, model, modelSelection)) {
      return yield* failure(
        "The selected model options are unsupported. Choose standard reasoning or context options.",
      );
    }
    const run = instance.textGeneration.generateStructured;
    if (!run) return yield* changed();
    const cwd = yield* files.makeTempDirectoryScoped({ prefix: "t3-cookhouse-" }).pipe(
      Effect.flatMap((path) => files.realPath(path)),
      Effect.mapError(() =>
        failure(
          "Unable to create an isolated working directory. Check the server's temporary storage.",
        ),
      ),
    );
    const request = Effect.suspend(() => run({ cwd, modelSelection, prompt, outputSchema }));
    // The managed ChatGPT runner already holds its broker's credential scope.
    const active =
      instance.auth?.withAccess && !snapshot.auth.subscriptionSharing
        ? instance.auth.withAccess(request)
        : request;
    // CLI diagnostics and decoder defects can contain credentials, prompt text or model output.
    const safe = active.pipe(
      Effect.mapError((error) => {
        if (isTextGenerationError(error)) {
          if (
            error.detail === SUBSCRIPTION_MODEL_UNAVAILABLE ||
            error.detail === SUBSCRIPTION_LIMIT
          )
            return failure(error.detail);
          if (error.detail.startsWith("Could not verify the") && error.detail.includes("login"))
            return failure("Sign in to the subscription and refresh this provider.");
          if (/timed out/i.test(error.detail)) return failure("The provider request timed out.");
          if (
            /invalid structured output|unexpected output format|failed to parse/i.test(error.detail)
          )
            return failure("The provider response did not match the requested schema.");
        }
        return failure("Generation failed. Check the selected subscription and CLI version.");
      }),
      Effect.catchDefect(() =>
        Effect.fail(failure("Unable to run the provider or decode its structured output.")),
      ),
    );
    const retired = instance.orchestrationAdapter.retired;
    return yield* retired
      ? Effect.raceFirst(safe, retired.pipe(Effect.andThen(() => Effect.fail(changed()))))
      : safe;
  }, Effect.scoped);

  const generate = Effect.fn("CookhouseProviders.generate")(function* <S extends Schema.Top>(
    input: GenerateInput<S>,
  ) {
    const { instanceId } = input.modelSelection;
    // Gates live for the lifetime of the server. Allocate one only for a registered id, then
    // resolve it again inside the gate in case an installation update replaced the instance.
    if (!(yield* registry.getInstance(instanceId))) return yield* changed();
    return yield* gate.execute(instanceId, execute(input)).pipe(
      Effect.timeoutOrElse({
        duration: "3 minutes",
        orElse: () =>
          Effect.fail(
            failure("The provider request timed out. Refresh the provider and try again."),
          ),
      }),
    );
  });

  return CookhouseProviders.of({ list, generate });
});

export const layer = Layer.effect(CookhouseProviders, make);
