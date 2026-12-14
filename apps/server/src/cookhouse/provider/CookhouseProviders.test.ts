import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderModel,
  TextGenerationError,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import type { ProviderTextGeneration } from "@t3tools/provider-core/server/textGeneration";
import { fromRunner } from "@t3tools/provider-core/server/textGenerationOperations";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as TestClock from "effect/testing/TestClock";
import { expect } from "vite-plus/test";

import { BUNDLED_CLAUDE_MODEL_CATALOG } from "../../provider/ClaudeModelCatalog.ts";
import * as ProviderInstallationGate from "../../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerSettingsService from "../../serverSettings.ts";
import { CookhouseProviders, layer } from "./CookhouseProviders.ts";

const projectId = ProjectId.make("kitchen");
const instanceId = ProviderInstanceId.make("codex");
const checkedAt = "1970-01-01T00:00:00Z";
const model: ServerProviderModel = {
  slug: "chosen",
  name: "Chosen",
  isCustom: false,
  capabilities: {
    optionDescriptors: [
      {
        id: "reasoningEffort",
        type: "select",
        label: "Reasoning",
        options: [{ id: "high", label: "High" }],
      },
    ],
  },
};
const alternative = {
  ...model,
  slug: "alternate",
  name: "Alternate",
  isDefault: true,
  capabilities: null,
};
const snapshot: ServerProvider = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  installed: true,
  enabled: true,
  status: "ready",
  version: null,
  auth: { status: "authenticated", type: "chatgpt" },
  checkedAt,
  models: [alternative, model],
  skills: [],
  slashCommands: [],
};
const request = {
  projectId,
  modelSelection: { instanceId, model: model.slug },
  prompt: "private prompt",
  outputSchema: Schema.Struct({ count: Schema.NumberFromString }),
};
const exhausted = { id: "primary", kind: "session", usedPercent: 100, label: "Session" } as const;

type Generate = NonNullable<ProviderTextGeneration["generateStructured"]>;

function instance(
  getSnapshot: Effect.Effect<ServerProvider>,
  generateStructured: Generate,
  initial = snapshot,
  retired?: Effect.Effect<void>,
): ProviderInstance {
  return {
    instanceId: initial.instanceId,
    driverKind: initial.driver,
    continuationIdentity: { driverKind: initial.driver, continuationKey: initial.instanceId },
    displayName: undefined,
    enabled: true,
    snapshot: { getSnapshot } as ProviderInstance["snapshot"],
    orchestrationAdapter: { retired } as ProviderInstance["orchestrationAdapter"],
    textGeneration: {
      ...fromRunner("test", () => Effect.die("Unexpected legacy operation")),
      generateStructured,
    },
  };
}

function service(
  instances: ProviderInstance[],
  settings: Parameters<typeof ServerSettingsService.layerTest>[0] = {},
) {
  const providers = layer.pipe(
    Layer.updateService(ProviderInstanceRegistry.ProviderInstanceRegistry, (empty) => ({
      ...empty,
      listInstances: Effect.succeed(instances),
      getInstance: (id) => Effect.succeed(instances.find((entry) => entry.instanceId === id)),
    })),
  );
  const dependencies = Layer.mergeAll(
    ProviderInstanceRegistry.layerEmpty,
    ServerSettingsService.layerTest(settings),
    ProviderInstallationGate.layer,
  );
  return Effect.service(CookhouseProviders).pipe(
    Effect.provide(providers.pipe(Layer.provide(dependencies))),
  );
}

class Multiplier extends Context.Service<Multiplier, number>()(
  "t3/cookhouse/provider/CookhouseProviders.test/Multiplier",
) {}

it.layer(NodeServices.layer)("CookhouseProviders", (it) => {
  it.effect(
    "forwards a non-default selection and decoder services in a fresh, disposable directory",
    () =>
      Effect.gen(function* () {
        const files = yield* FileSystem.FileSystem;
        const directories: string[] = [];
        const selection = {
          ...request.modelSelection,
          options: [{ id: "reasoningEffort", value: "high" }],
        };
        const outputSchema = Schema.String.pipe(
          Schema.decodeTo(
            Schema.Number,
            SchemaTransformation.transformEffect({
              decode: (value) => Effect.map(Multiplier, (multiplier) => Number(value) * multiplier),
              encode: (value) => Effect.succeed(String(value)),
            }),
          ),
        );
        const providers = yield* service([
          instance(
            Effect.succeed(snapshot),
            ({ prompt, modelSelection, cwd, outputSchema: schema }) =>
              Effect.gen(function* () {
                expect(prompt).toBe(request.prompt);
                expect(modelSelection).toEqual(selection);
                expect(yield* files.readDirectory(cwd)).toEqual([]);
                directories.push(cwd);
                const value = yield* Schema.decodeEffect(schema)("7");
                return { value, tokens: 123 };
              }).pipe(Effect.orDie),
          ),
        ]);
        const candidates = yield* providers.list(projectId);
        expect(candidates[1]?.rank).toBeGreaterThan(candidates[0]!.rank);
        expect(candidates[1]).toMatchObject({
          isDefault: false,
          available: true,
          contextWindow: null,
          reason: null,
        });
        const run = providers
          .generate({ ...request, modelSelection: selection, outputSchema })
          .pipe(Effect.provideService(Multiplier, 6));
        expect(yield* run).toEqual({ value: 42, tokens: 123 });
        expect(yield* run).toEqual({ value: 42, tokens: 123 });
        expect(new Set(directories).size).toBe(2);
        for (const directory of directories) expect(yield* files.exists(directory)).toBe(false);
      }),
  );

  it.effect(
    "revalidates the exact model, project, account and quota on every request without fallback",
    () =>
      Effect.gen(function* () {
        let current = snapshot;
        let attempts = 0;
        const selected = instance(
          Effect.sync(() => current),
          () => {
            attempts++;
            return Effect.die("unexpected generation");
          },
        );
        const blocked = ProjectId.make("blocked");
        const providers = yield* service([selected], {
          projectSettingsOverrides: {
            [blocked]: { providerInstances: { [instanceId]: { enabled: false } } },
          },
        });
        expect((yield* providers.list(projectId)).every((candidate) => candidate.available)).toBe(
          true,
        );
        expect((yield* providers.list(blocked))[0]?.reason).toContain("project");
        yield* Effect.flip(providers.generate({ ...request, projectId: blocked }));
        const changes: Partial<ServerProvider>[] = [
          { enabled: false },
          { installed: false },
          { status: "warning" },
          { availability: "unavailable", unavailableReason: "untrusted diagnostic" },
          { auth: { status: "unauthenticated" } },
          { auth: { status: "unknown" } },
          { auth: { status: "authenticated", type: "apiKey" } },
          { auth: { ...snapshot.auth, endpoint: "https://example.invalid" } },
          { modelsRetained: true },
          { supportsTextGeneration: false },
          { models: [alternative, { ...model, supportsTextGeneration: false }] },
          { models: [alternative, { ...model, isCustom: true }] },
          { usageLimits: { checkedAt, windows: [exhausted] } },
          { usageLimits: { checkedAt, windows: [], unavailable: { reason: "probeFailed" } } },
          {
            usageLimits: {
              checkedAt,
              windows: [{ ...exhausted, id: "individual", usedPercent: 10 }],
            },
          },
        ];
        for (const change of changes) {
          current = { ...snapshot, ...change };
          const item = (yield* providers.list(projectId)).find(
            (entry) => entry.model === model.slug,
          );
          expect(item?.available).toBe(false);
          expect(item?.reason).toBeTruthy();
          expect(item?.reason).not.toContain("untrusted diagnostic");
          expect((yield* Effect.flip(providers.generate(request))).detail).toBe(item?.reason);
        }
        current = { ...snapshot, models: [alternative] };
        expect((yield* Effect.flip(providers.generate(request))).detail).toContain(
          "no longer listed",
        );
        current = snapshot;
        for (const options of [
          [{ id: "serviceTier", value: "fast" }],
          [{ id: "reasoningEffort", value: "invalid" }],
        ]) {
          yield* Effect.flip(
            providers.generate({
              ...request,
              modelSelection: { ...request.modelSelection, options },
            }),
          );
        }
        const collision = yield* service([selected], {
          textGenerators: {
            [instanceId]: {
              kind: "openaiCompatible",
              enabled: true,
              baseUrl: "https://example.invalid",
              apiKey: "",
            },
          },
        });
        expect((yield* Effect.flip(collision.generate(request))).detail).toContain(
          "API text generator",
        );
        expect(attempts).toBe(0);
      }),
  );

  it.effect("routes by exact instance when only one of two accounts is enabled for a project", () =>
    Effect.gen(function* () {
      const second = {
        ...snapshot,
        instanceId: ProviderInstanceId.make("team"),
        displayName: "Team",
      };
      const calls: string[] = [];
      const providers = yield* service(
        [snapshot, second].map((account) =>
          instance(
            Effect.succeed(account),
            () => {
              calls.push(account.instanceId);
              return Effect.fail(
                new TextGenerationError({ operation: "test", detail: "no quota" }),
              );
            },
            account,
          ),
        ),
        {
          providerInstances: { [second.instanceId]: { driver: snapshot.driver, enabled: false } },
          projectSettingsOverrides: {
            [projectId]: {
              providerInstances: {
                [instanceId]: { enabled: false },
                [second.instanceId]: { enabled: true },
              },
            },
          },
        },
      );
      const listed = yield* providers.list(projectId);
      expect(listed.filter((item) => item.available).map((item) => item.instanceId)).toEqual([
        second.instanceId,
        second.instanceId,
      ]);
      for (const id of [instanceId, second.instanceId, ProviderInstanceId.make("removed")]) {
        yield* Effect.flip(
          providers.generate({
            ...request,
            modelSelection: { ...request.modelSelection, instanceId: id },
          }),
        );
      }
      expect(calls).toEqual([second.instanceId]);
    }),
  );

  it.effect.each(["Claude Pro", "Claude Max 5x Subscription"])(
    "limits only affected models until reset and accepts native managed subscription sharing with %s",
    (plan) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(0);
        const claudeModel = BUNDLED_CLAUDE_MODEL_CATALOG.models[0]!.model;
        const claude = {
          ...snapshot,
          driver: ProviderDriverKind.make("claudeAgent"),
          instanceId: ProviderInstanceId.make("claudeAgent"),
          auth: { ...snapshot.auth, type: plan },
          models: [claudeModel],
          usageLimits: { checkedAt, windows: [{ ...exhausted, id: "seven_day_another_model" }] },
        };
        let current: ServerProvider = {
          ...snapshot,
          usageLimits: {
            checkedAt,
            windows: [{ ...exhausted, modelIds: [model.slug], resetsAt: "1970-01-01T00:01:00Z" }],
          },
        };
        const providers = yield* service([
          instance(
            Effect.sync(() => current),
            () => Effect.die("unused"),
          ),
          instance(Effect.succeed(claude), () => Effect.die("unused"), claude),
        ]);
        expect((yield* providers.list(projectId)).map((item) => item.available)).toEqual([
          true,
          false,
          true,
        ]);
        yield* TestClock.adjust("1 minute");
        expect((yield* providers.list(projectId))[1]?.available).toBe(true);
        current = {
          ...snapshot,
          auth: { ...snapshot.auth, subscriptionSharing: true },
          usageLimits: { checkedAt, windows: [], unavailable: { reason: "unsupported" } },
        };
        expect((yield* providers.list(projectId))[1]?.available).toBe(true);
      }),
  );

  it.effect.each(["interrupt", "timeout", "retire"] as const)(
    "cleans up in-flight work on %s",
    (action) =>
      Effect.gen(function* () {
        const files = yield* FileSystem.FileSystem;
        const started = yield* Deferred.make<string>();
        const retired = yield* Deferred.make<void>();
        const stopped = yield* Deferred.make<void>();
        const providers = yield* service([
          instance(
            Effect.succeed(snapshot),
            ({ cwd }) =>
              Deferred.succeed(started, cwd).pipe(
                Effect.andThen(Effect.never),
                Effect.onInterrupt(() => Deferred.succeed(stopped, undefined)),
              ),
            snapshot,
            Deferred.await(retired),
          ),
        ]);
        const fiber = yield* Effect.forkChild(providers.generate(request));
        const directory = yield* Deferred.await(started);
        if (action === "interrupt") yield* Fiber.interrupt(fiber);
        else {
          if (action === "timeout") yield* TestClock.adjust("3 minutes");
          else yield* Deferred.succeed(retired, undefined);
          const error = yield* Effect.flip(Fiber.join(fiber));
          expect(error.detail).toContain(action === "timeout" ? "timed out" : "changed");
        }
        expect(yield* Deferred.isDone(stopped)).toBe(true);
        expect(yield* files.exists(directory)).toBe(false);
      }),
  );

  it.effect("keeps CLI output, decoder failures and credentials out of reported errors", () =>
    Effect.gen(function* () {
      const error = new TextGenerationError({
        operation: "provider",
        detail: request.prompt,
        cause: new Error("secret"),
      });
      for (const failed of [Effect.fail(error), Effect.die(error)]) {
        const providers = yield* service([instance(Effect.succeed(snapshot), () => failed)]);
        const reported = yield* Effect.flip(providers.generate(request));
        expect(reported.message).not.toContain(request.prompt);
        expect(reported.cause).toBeUndefined();
      }
    }),
  );
});
