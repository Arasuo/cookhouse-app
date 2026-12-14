import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import {
  type CodexSettings,
  DEFAULT_TEXT_GENERATION_REASONING_EFFORT,
  type ServerProvider,
  type ServerProviderModel,
  TextGenerationError,
} from "@t3tools/contracts";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";

import { resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import {
  codexExecLaunchArgs,
  codexMcpListLaunchArgs,
  resolveCodexLaunchArgs,
} from "../provider/codexLaunchArgs.ts";
import { codexAppServerEnvironment, probeCodexCliVersion } from "../provider/CodexProvider.ts";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import type { StructuredGenerationResult } from "@t3tools/provider-core/server/textGeneration";
import {
  normalizeCliError,
  toJsonSchemaObject,
} from "@t3tools/provider-core/server/textGenerationUtils";
import {
  codexModelFamily,
  getModelSelectionStringOptionValue,
  getProviderOptionCurrentValue,
  readCustomModelEntries,
} from "@t3tools/shared/model";
import { getCodexServiceTierOptionValue } from "../codexModelOptions.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  MAX_SUBSCRIPTION_OUTPUT_BYTES,
  SUBSCRIPTION_LIMIT,
  SUBSCRIPTION_MODEL_UNAVAILABLE,
  readSubscriptionOutput,
  subscriptionEnvironment,
  verifySubscriptionLogin,
} from "./subscription.ts";

const CODEX_TIMEOUT_MS = 180_000;
const CODEX_MCP_LIST_TIMEOUT_MS = 10_000;
// Plugins/apps add MCP servers; use trailing config overrides because --disable loses to user -c flags.
// Codex also reads the legacy connectors key for apps.
const CODEX_CURRENT_PLUGIN_FLAGS = [
  "--config",
  "features.plugins=false",
  "--config",
  "features.apps=false",
] as const;
const CODEX_NO_PLUGIN_ARGS = [
  "--config",
  "features.connectors=false",
  ...CODEX_CURRENT_PLUGIN_FLAGS,
] as const;

// --ignore-user-config retains the selected CODEX_HOME login. The read-only sandbox alone
// still permits shell commands, and model catalogs can enable agents independently.
const ISOLATED_ARGS = [
  "--strict-config",
  "--ignore-user-config",
  "--ignore-rules",
  "--json",
  ...[
    // Current CLIs send configuration notices as untyped error items, the same as a
    // model reroute. Avoid deprecated aliases and only silence the unstable-feature notice.
    "suppress_unstable_features_warning=true",
    'approval_policy="never"',
    'web_search="disabled"',
    "agents.enabled=false",
    "features.multi_agent=false",
    "features.multi_agent_v2=false",
    "features.shell_tool=false",
    "features.unified_exec=false",
    "features.shell_snapshot=false",
    "features.code_mode=false",
    "features.code_mode_only=false",
    "features.tool_suggest=false",
    "features.standalone_web_search=false",
    "features.view_image=false",
    "features.image_generation=false",
    "features.browser_use=false",
    "features.computer_use=false",
    "features.goals=false",
    "features.memories=false",
    "features.js_repl=false",
    "features.plugin_hooks=false",
    "features.request_permissions_tool=false",
    "features.deferred_executor=false",
    "features.send_message_to_user_async=false",
    "features.token_budget=false",
    "features.current_time_reminder=false",
    "features.sleep_tool=false",
    "features.step_model_switching=false",
    "features.skip_host_skill_discovery=true",
    "features.skill_search=false",
    "features.skill_mcp_dependency_install=false",
    "include_environment_context=false",
    "skills.include_instructions=false",
    "project_doc_max_bytes=0",
    "tools.update_plan.enabled=false",
    "tools.experimental_request_user_input.enabled=false",
  ].flatMap((setting) => ["--config", setting]),
];

// A remote Codex catalog can restore code mode and apply_patch independently of feature flags.
// Pin just the instance's selected model, with its reasoning levels and no tool declarations.
function isolatedModelCatalog(model: ServerProviderModel) {
  const reasoning = model.capabilities?.optionDescriptors?.find(
    (descriptor) => descriptor.id === "reasoningEffort" && descriptor.type === "select",
  );
  const levels = reasoning?.type === "select" ? reasoning.options : [];
  return {
    models: [
      {
        slug: model.slug,
        display_name: model.name,
        visibility: "list",
        supported_in_api: true,
        priority: 0,
        supported_reasoning_levels: levels.map(({ id, label }) => ({
          effort: id,
          description: label,
        })),
        default_reasoning_level: getProviderOptionCurrentValue(reasoning),
        support_verbosity: false,
        base_instructions:
          "Return the requested structured response using only the supplied input.",
        input_modalities: ["text"],
        shell_type: "disabled",
        tool_mode: "direct",
        apply_patch_tool_type: null,
        experimental_supported_tools: [],
        node_repl_disabled: true,
        truncation_policy: { mode: "bytes", limit: 10_000 },
      },
    ],
  };
}

const decodeExecEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      message: Schema.optionalKey(Schema.String),
      error: Schema.optionalKey(Schema.Struct({ message: Schema.String })),
      item: Schema.optionalKey(
        Schema.Struct({
          type: Schema.String,
          text: Schema.optionalKey(Schema.String),
          severity: Schema.optionalKey(Schema.String),
        }),
      ),
      usage: Schema.optionalKey(Schema.Unknown),
    }),
  ),
);
const decodeExecUsage = Schema.decodeUnknownOption(
  Schema.Struct({
    input_tokens: Schema.Natural,
    output_tokens: Schema.Natural,
  }),
);

// Stop the scoped process on the first unrecognized action. A final message on its own cannot
// prove the CLI completed the selected model's turn without calling a tool or rerouting.
const readStructuredResult = Effect.fn("CodexTextGeneration.readStructuredResult")(function* <E>(
  stream: Stream.Stream<Uint8Array, E>,
) {
  const invalid = () =>
    new TextGenerationError({
      operation: "generateStructured",
      detail: "Codex reported an unexpected action, model change or incomplete response.",
    });
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let tokens: number | undefined;
  let message: string | undefined;
  let completed = false;
  yield* stream.pipe(
    Stream.mapError(invalid),
    Stream.concat(Stream.make(undefined)),
    Stream.mapEffect((chunk) => {
      bytes += chunk?.byteLength ?? 0;
      if (bytes > MAX_SUBSCRIPTION_OUTPUT_BYTES) return Effect.fail(invalid());
      return Effect.try({
        try: () => decoder.decode(chunk, { stream: chunk !== undefined }),
        catch: invalid,
      });
    }),
    Stream.splitLines,
    Stream.runForEach((line) => {
      if (!line.trim()) return Effect.void;
      const event = Option.getOrUndefined(decodeExecEvent(line));
      if (!event || completed) return Effect.fail(invalid());
      if (event.type === "error" || event.type === "turn.failed") {
        const reason = event.message ?? event.error?.message ?? "";
        const detail = /model is not supported when using Codex with a ChatGPT account/i.test(
          reason,
        )
          ? SUBSCRIPTION_MODEL_UNAVAILABLE
          : /usage limit|rate limit|quota exceeded|overloaded|capacity reached/i.test(reason)
            ? SUBSCRIPTION_LIMIT
            : null;
        return Effect.fail(
          detail ? new TextGenerationError({ operation: "generateStructured", detail }) : invalid(),
        );
      }
      if (event.type === "thread.started" || event.type === "turn.started") return Effect.void;
      if (event.type === "item.started" || event.type === "item.completed") {
        const item = event.item;
        // Config deprecations have warning severity. Model reroutes are error items without it.
        if (item?.type === "reasoning" || (item?.type === "error" && item.severity === "warning"))
          return Effect.void;
        if (item?.type !== "agent_message") return Effect.fail(invalid());
        if (event.type === "item.completed") message = item.text;
        return Effect.void;
      }
      if (event.type !== "turn.completed") return Effect.fail(invalid());
      completed = true;
      const usage = Option.getOrUndefined(decodeExecUsage(event.usage));
      if (usage) {
        const total = usage.input_tokens + usage.output_tokens;
        if (total > 0 && Number.isSafeInteger(total)) tokens = total;
      }
      return Effect.void;
    }),
  );
  if (!completed || !message) return yield* invalid();
  return { message, tokens };
});

const CodexMcpServers = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ name: Schema.String, enabled: Schema.Boolean })),
);
const decodeCodexMcpServers = Schema.decodeEffect(CodexMcpServers);

// mcp_servers={} merges instead of replacing; disable named entries and quote dotted names.
const codexMcpServersOff = (names: ReadonlyArray<string>): string | null =>
  names.length === 0
    ? null
    : `mcp_servers={${names.map((name) => `${JSON.stringify(name)}={enabled=false}`).join(",")}}`;
// Codex splits -c keys at the first "=" and on every dot, so only those names take a dotted flag.
const codexMcpServerOffFlags = (names: ReadonlyArray<string>) =>
  names.flatMap((name) =>
    name.includes(".") || name.includes("=")
      ? []
      : ["--config", `mcp_servers.${name}.enabled=false`],
  );
const encodeJsonString = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
type CodexTextGenerationSnapshot = Pick<ServerProvider, "models" | "version" | "installedVersion">;
// Codex's own snake_case feature names; Codex special-cases an ephemeral "thread_title".
const CODEX_THREAD_SOURCE = {
  generateStructured: "structured_generation",
  generateThreadTitle: "thread_title",
  generateCommitMessage: "commit_message",
  generatePrContent: "pr_content",
  generateBranchName: "branch_name",
  generateReviewGuide: "review_guide",
  generateTranscriptionPostProcessing: "transcription_post_processing",
} as const satisfies Record<TextGenerationOperations.Operation, string>;
// Without it `codex exec` tags these threads "user", like a user's own chat. Codex 0.150 added it.
const codexThreadSourceArgs = (
  snapshot: CodexTextGenerationSnapshot,
  operation: TextGenerationOperations.Operation,
) => {
  const version =
    snapshot.installedVersion !== undefined ? snapshot.installedVersion : snapshot.version;
  return version != null &&
    parseSemver(version) !== null &&
    compareSemverVersions(version, "0.150.0") >= 0
    ? ["--thread-source", CODEX_THREAD_SOURCE[operation]]
    : [];
};
export const makeCodexTextGeneration = Effect.fn("makeCodexTextGeneration")(function* (
  codexConfig: CodexSettings,
  environment?: NodeJS.ProcessEnv,
  getSnapshot: Effect.Effect<CodexTextGenerationSnapshot> = Effect.succeed({
    models: [],
    version: null,
  }),
  resolveRuntime?: Effect.Effect<
    import("../provider/CodexManagedRuntime.ts").CodexEffectiveRuntime,
    import("@t3tools/contracts").ProviderSetupError,
    Scope.Scope
  >,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const commandSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const serverConfig = yield* Effect.service(ServerConfig.ServerConfig);
  const resolvedEnvironment = environment ?? process.env;

  const readStreamAsString = <E>(
    operation: string,
    stream: Stream.Stream<Uint8Array, E>,
  ): Effect.Effect<string, TextGenerationError> =>
    stream.pipe(
      Stream.decodeText(),
      Stream.runFold(
        () => "",
        (acc, chunk) => acc + chunk,
      ),
      Effect.mapError((cause) =>
        normalizeCliError("codex", operation, cause, "Failed to collect process output"),
      ),
    );

  const writeTempFile = (operation: string, prefix: string, content: string) =>
    fileSystem
      .makeTempFileScoped({
        prefix: `t3code-${prefix}-${process.pid}-`,
      })
      .pipe(
        // Codex cannot open a path that runs through a symlinked temp directory (Arch's /tmp),
        // so hand it the resolved path.
        Effect.flatMap((filePath) =>
          fileSystem.realPath(filePath).pipe(Effect.orElseSucceed(() => filePath)),
        ),
        Effect.tap((filePath) => fileSystem.writeFileString(filePath, content)),
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation,
              detail: `Failed to write temp file`,
              cause,
            }),
        ),
      );

  const encodeJsonForOperation = (
    operation: TextGenerationOperations.Operation,
    value: unknown,
  ): Effect.Effect<string, TextGenerationError> =>
    encodeJsonString(value).pipe(
      Effect.mapError(
        (cause) =>
          new TextGenerationError({
            operation,
            detail: "Failed to encode structured output schema.",
            cause,
          }),
      ),
    );

  const materializeImageAttachments = Effect.fn("materializeImageAttachments")(function* (
    attachments: TextGenerationOperations.Request<Schema.Top>["attachments"],
  ) {
    if (!attachments || attachments.length === 0) {
      return [];
    }

    const imagePaths: string[] = [];
    for (const attachment of attachments) {
      if (attachment.type !== "image") {
        continue;
      }

      const resolvedPath = resolveAttachmentPath({
        attachmentsDir: serverConfig.attachmentsDir,
        attachment,
      });
      if (!resolvedPath || !path.isAbsolute(resolvedPath)) {
        continue;
      }
      const fileInfo = yield* fileSystem.stat(resolvedPath).pipe(Effect.orElseSucceed(() => null));
      if (!fileInfo || fileInfo.type !== "File") {
        continue;
      }
      imagePaths.push(resolvedPath);
    }
    return imagePaths;
  });

  // No override turns every MCP server off, so a run whose servers cannot be listed would leave
  // them able to act on the prompt; it fails instead.
  const listEnabledMcpServers = Effect.fn("listEnabledMcpServers")(function* (input: {
    readonly operation: TextGenerationOperations.Operation;
    readonly binary: string;
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
    readonly launchArgs: ReadonlyArray<string>;
  }) {
    const failed = (reason: string, cause?: unknown) =>
      Effect.logWarning("codex mcp list failed; text generation stops", { reason }).pipe(
        Effect.andThen(
          Effect.fail(
            new TextGenerationError({
              operation: input.operation,
              detail: "Codex could not list its MCP servers to turn them off for this request.",
              ...(cause === undefined ? {} : { cause }),
            }),
          ),
        ),
      );
    const listed = yield* Effect.gen(function* () {
      const spawnCommand = yield* resolveSpawnCommand(
        input.binary,
        [...input.launchArgs, ...CODEX_NO_PLUGIN_ARGS, "mcp", "list", "--json"],
        { env: input.env },
      );
      const child = yield* commandSpawner.spawn(
        ChildProcess.make(spawnCommand.command, spawnCommand.args, {
          env: input.env,
          cwd: input.cwd,
          shell: spawnCommand.shell,
          forceKillAfter: "1 second",
        }),
      );
      const [stdout, , exitCode] = yield* Effect.all(
        [
          input.operation === "generateStructured"
            ? readSubscriptionOutput(child.stdout)
            : child.stdout.pipe(Stream.decodeText(), Stream.mkString),
          child.stderr.pipe(Stream.runDrain),
          child.exitCode,
        ],
        { concurrency: "unbounded" },
      );
      return { stdout, exitCode };
    }).pipe(
      Effect.scoped,
      Effect.timeoutOption(CODEX_MCP_LIST_TIMEOUT_MS),
      Effect.catch((cause) => failed("spawn", cause)),
    );
    if (Option.isNone(listed)) return yield* failed("timeout");
    if (listed.value.exitCode !== 0) return yield* failed("exit");
    const servers = yield* decodeCodexMcpServers(listed.value.stdout).pipe(
      Effect.catch((cause) => failed("decode", cause)),
    );
    return servers.filter((server) => server.enabled).map((server) => server.name);
  });

  const runCodexJson = Effect.fn("runCodexJson")(function* <S extends Schema.Top>({
    operation,
    cwd,
    prompt,
    outputSchema: outputSchemaJson,
    modelSelection,
    attachments,
    investigate,
  }: TextGenerationOperations.Request<S, TextGenerationOperations.Operation>): Effect.fn.Return<
    StructuredGenerationResult<S>,
    TextGenerationError,
    S["DecodingServices"] | Scope.Scope
  > {
    const isolated = operation === "generateStructured";
    const imagePaths = yield* materializeImageAttachments(attachments);
    const schemaJson = yield* encodeJsonForOperation(
      operation,
      toJsonSchemaObject(isolated ? Schema.toEncoded(outputSchemaJson) : outputSchemaJson),
    );
    const schemaPath = yield* writeTempFile(operation, "codex-schema", schemaJson);
    const outputPath = isolated ? undefined : yield* writeTempFile(operation, "codex-output", "");

    const runCodexCommand = Effect.fn("runCodexJson.runCodexCommand")(function* () {
      const resolved = resolveRuntime
        ? yield* resolveRuntime.pipe(
            Effect.mapError(
              (cause) => new TextGenerationError({ operation, detail: cause.detail }),
            ),
          )
        : undefined;
      const effectiveConfig = resolved?.config ?? codexConfig;
      const effectiveEnvironment = resolved?.environment ?? resolvedEnvironment;
      const snapshot = yield* getSnapshot;
      const models = snapshot.models;
      const requestedModel = modelSelection.model;
      const listed = models.filter((candidate) => !candidate.isCustom);
      let model = requestedModel;
      let fellBack = false;
      let catalogPath: string | undefined;
      if (isolated) {
        const selected = listed.find((candidate) => candidate.slug === requestedModel);
        if (!selected || selected.supportsTextGeneration === false) {
          return yield* new TextGenerationError({
            operation,
            detail:
              "The selected Codex model is no longer listed. Refresh the provider and select a model.",
          });
        }
        catalogPath = yield* writeTempFile(
          operation,
          "codex-catalog",
          yield* encodeJsonForOperation(operation, isolatedModelCatalog(selected)),
        );
      } else {
        const requestedFamily = codexModelFamily(requestedModel);
        const matchedModel =
          models.find((candidate) => candidate.slug === requestedModel)?.slug ??
          // Managed snapshots omit configured custom models; send those as requested.
          readCustomModelEntries(codexConfig.customModels).find(
            (entry) => entry.slug === requestedModel,
          )?.slug ??
          listed.find((candidate) => codexModelFamily(candidate.slug) === requestedFamily)?.slug;
        model =
          matchedModel ??
          listed.find((candidate) => candidate.isDefault)?.slug ??
          listed.find((candidate) => !candidate.isLegacy)?.slug ??
          listed[0]?.slug ??
          requestedModel;
        // The selection's options were chosen for the requested model and may not fit a fallback.
        fellBack = matchedModel === undefined && model !== requestedModel;
      }
      const launchArgs = isolated
        ? (resolved?.config.launchArgs ?? "")
        : resolveCodexLaunchArgs(effectiveConfig.launchArgs, effectiveEnvironment);
      const reasoningEffort =
        (fellBack
          ? undefined
          : getModelSelectionStringOptionValue(modelSelection, "reasoningEffort")) ??
        (isolated ? undefined : DEFAULT_TEXT_GENERATION_REASONING_EFFORT);
      const serviceTier =
        isolated || resolved || fellBack
          ? undefined
          : getCodexServiceTierOptionValue(modelSelection);
      const binary = effectiveConfig.binaryPath || "codex";
      const env = {
        ...codexAppServerEnvironment(
          isolated ? subscriptionEnvironment(effectiveEnvironment, "codex") : effectiveEnvironment,
        ),
        // The packaged desktop's managed token helper re-invokes Electron as Node.
        ...(isolated && resolved && effectiveEnvironment.ELECTRON_RUN_AS_NODE === "1"
          ? { ELECTRON_RUN_AS_NODE: "1" }
          : {}),
        ...(effectiveConfig.homePath
          ? {
              CODEX_HOME: expandHomePath(
                effectiveConfig.homePath,
                yield* HostProcess.HomeDirectory,
              ),
            }
          : {}),
      };
      if (isolated && !resolved) {
        yield* verifySubscriptionLogin({ provider: "codex", binary, cwd, env }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, commandSpawner),
        );
      }
      // exec ignores the user config. List only machine-level MCP servers against an empty
      // home, since disabling a server absent from exec's config creates an invalid transport.
      const enabledMcpServers = yield* listEnabledMcpServers({
        operation,
        binary,
        cwd,
        env: isolated ? { ...env, CODEX_HOME: path.dirname(schemaPath) } : env,
        launchArgs: isolated ? [] : codexMcpListLaunchArgs(launchArgs),
      });
      if (isolated && enabledMcpServers.length > 0) {
        return yield* new TextGenerationError({
          operation,
          detail: "Codex requires managed MCP servers. Select a provider without required tools.",
        });
      }
      const mcpServersOff = codexMcpServersOff(enabledMcpServers);
      const execLaunchArgs = codexExecLaunchArgs(launchArgs);
      // A user's daybreak=true fails models without Daybreak. Strict config rejects the key
      // before Codex 0.161. Probe the executable because discovery may predate a CLI replacement.
      // Unknown versions leave the key unset.
      const strictConfig = execLaunchArgs.includes("--strict-config");
      const strictConfigVersion = strictConfig
        ? yield* probeCodexCliVersion({ binaryPath: binary, cwd, environment: env })
        : null;
      const disableDaybreak =
        !strictConfig ||
        (strictConfigVersion != null &&
          parseSemver(strictConfigVersion) !== null &&
          compareSemverVersions(strictConfigVersion, "0.161.0") >= 0);
      // A launch-arg mcp_servers={...} table replaces ours and can re-enable dotted names.
      const launchArgsSetMcpTable = execLaunchArgs.some((arg) => /\bmcp_servers\s*=/.test(arg));
      const spawnCommand = yield* resolveSpawnCommand(
        binary,
        [
          "exec",
          // Before launch args: a later table would replace servers their -c flags define.
          ...(mcpServersOff ? ["--config", mcpServersOff] : []),
          ...execLaunchArgs,
          // A user's MCP server could act on the text-generation prompt.
          ...(isolated ? CODEX_CURRENT_PLUGIN_FLAGS : CODEX_NO_PLUGIN_ARGS),
          ...(isolated ? ISOLATED_ARGS : []),
          ...(catalogPath
            ? [
                "--config",
                `model_catalog_json=${yield* encodeJsonForOperation(operation, catalogPath)}`,
              ]
            : []),
          ...(isolated && !resolved
            ? [
                "--config",
                'model_provider="openai"',
                "--config",
                'forced_login_method="chatgpt"',
                "--config",
                'cli_auth_credentials_store="file"',
              ]
            : []),
          ...(mcpServersOff && launchArgsSetMcpTable ? ["--config", mcpServersOff] : []),
          // After launch args, so a launch arg's enabled=true cannot turn a server back on.
          ...codexMcpServerOffFlags(enabledMcpServers),
          "--ephemeral",
          ...codexThreadSourceArgs(snapshot, operation),
          "--skip-git-repo-check",
          "-s",
          "read-only",
          "--model",
          model,
          ...(reasoningEffort
            ? [
                "--config",
                `model_reasoning_effort=${yield* encodeJsonForOperation(operation, reasoningEffort)}`,
              ]
            : []),
          // Current Codex gives hooks precedence over the historical codex_hooks alias.
          ...(isolated ? [] : ["--config", "features.codex_hooks=false"]),
          "--config",
          "features.hooks=false",
          ...(disableDaybreak ? ["--config", "daybreak=false"] : []),
          ...(serviceTier ? ["--config", `service_tier="${serviceTier}"`] : []),
          "--output-schema",
          schemaPath,
          ...(outputPath ? ["--output-last-message", outputPath] : []),
          ...imagePaths.flatMap((imagePath) => ["--image", imagePath]),
          "-",
        ],
        { env },
      );
      const command = ChildProcess.make(spawnCommand.command, spawnCommand.args, {
        env,
        cwd,
        shell: spawnCommand.shell,
        stdin: {
          stream: Stream.encodeText(Stream.make(prompt)),
        },
        forceKillAfter: "1 second",
      });

      const child = yield* commandSpawner
        .spawn(command)
        .pipe(
          Effect.mapError((cause) =>
            normalizeCliError("codex", operation, cause, "Failed to spawn Codex CLI process"),
          ),
        );

      const exit = child.exitCode.pipe(
        Effect.mapError((cause) =>
          normalizeCliError("codex", operation, cause, "Failed to read Codex CLI exit code"),
        ),
      );
      if (!outputPath) {
        const [result, , exitCode] = yield* Effect.all(
          [
            readStructuredResult(child.stdout),
            child.stderr.pipe(Stream.runDrain, Effect.ignore),
            exit,
          ],
          { concurrency: "unbounded" },
        );
        if (exitCode !== 0) {
          return yield* new TextGenerationError({
            operation,
            detail:
              "Codex could not complete the request. Check the CLI version, login and usage limits.",
          });
        }
        return result;
      }
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [
          readStreamAsString(operation, child.stdout),
          readStreamAsString(operation, child.stderr),
          exit,
        ],
        { concurrency: "unbounded" },
      );

      if (exitCode !== 0) {
        const stderrDetail = stderr.trim();
        const stdoutDetail = stdout.trim();
        const detail = stderrDetail.length > 0 ? stderrDetail : stdoutDetail;
        return yield* new TextGenerationError({
          operation,
          detail:
            detail.length > 0
              ? `Codex CLI command failed: ${detail}`
              : `Codex CLI command failed with code ${exitCode}.`,
        });
      }
      const message = yield* fileSystem.readFileString(outputPath).pipe(
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation,
              detail: "Failed to read Codex output file.",
              cause,
            }),
        ),
      );
      return { message, tokens: undefined };
    });

    const { message, tokens } = yield* runCodexCommand().pipe(
      Effect.scoped,
      Effect.timeoutOption(investigate?.timeoutMs ?? CODEX_TIMEOUT_MS),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              new TextGenerationError({ operation, detail: "Codex CLI request timed out." }),
            ),
          onSome: Effect.succeed,
        }),
      ),
    );

    const decodeOutput = Schema.decodeEffect(Schema.fromJsonString(outputSchemaJson));

    const value = yield* decodeOutput(message).pipe(
      Effect.catchTags({
        SchemaError: (cause) =>
          Effect.fail(
            new TextGenerationError({
              operation,
              detail: "Codex returned invalid structured output.",
              cause,
            }),
          ),
      }),
    );
    return { value, ...(tokens !== undefined ? { tokens } : {}) };
  });

  return TextGenerationOperations.fromStructuredRunner("CodexTextGeneration", runCodexJson);
});
