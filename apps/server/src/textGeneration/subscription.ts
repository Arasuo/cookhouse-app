import { TextGenerationError } from "@t3tools/contracts";
import { collectUint8StreamText } from "@t3tools/provider-core/server/collectStreamText";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

// Fixed failure categories are safe to propagate through the worker boundary. CLI diagnostics
// can include credentials, prompts, and partial model output and must never cross it.
export const SUBSCRIPTION_MODEL_UNAVAILABLE =
  "The signed-in subscription does not support this model. Choose another available model.";
export const SUBSCRIPTION_LIMIT = "The provider reported a usage or capacity limit.";

// Keep the selected login and executable search path. In particular, never forward API keys,
// endpoint overrides, process injection variables or the parent agent's session credentials.
const HOST_VARIABLES = new Set([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "HOME",
  "USERPROFILE",
  "USER",
  "APPDATA",
  "LOCALAPPDATA",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "TEMP",
  "TMP",
]);

export function subscriptionEnvironment(
  environment: NodeJS.ProcessEnv,
  provider: "codex" | "claude",
): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(environment)) {
    if (HOST_VARIABLES.has(key.toUpperCase())) result[key] = value;
  }
  if (provider === "codex") {
    result.CODEX_HOME = environment.CODEX_HOME;
  } else {
    result.CLAUDE_CONFIG_DIR = environment.CLAUDE_CONFIG_DIR;
    result.CLAUDE_CODE_OAUTH_TOKEN = environment.CLAUDE_CODE_OAUTH_TOKEN;
    result.CLAUDE_CODE_ENTRYPOINT = "t3-code";
    result.CLAUDE_CODE_SAFE_MODE = "1";
    result.CLAUDE_CODE_DISABLE_BACKGROUND_TASKS = "1";
    result.CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK = "1";
    result.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = "1";
  }
  return result;
}

const decodeClaudeStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      loggedIn: Schema.Literal(true),
      authMethod: Schema.Literals(["claude.ai", "oauth_token"]),
      apiProvider: Schema.Literal("firstParty"),
      apiKeySource: Schema.optionalKey(Schema.Literal("none")),
    }),
  ),
);

// A cached account can have signed out or switched to an API key since discovery. Check the
// effective CLI environment without sending the prompt or reading credentials ourselves.
export const verifySubscriptionLogin = Effect.fn("TextGeneration.verifySubscriptionLogin")(
  function* (input: {
    readonly provider: "codex" | "claude";
    readonly binary: string;
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
  }) {
    const { provider, binary, cwd, env } = input;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const args =
      provider === "codex"
        ? ["--config", 'cli_auth_credentials_store="file"', "login", "status"]
        : ["--setting-sources", "", "auth", "status", "--json"];
    const launch = yield* resolveSpawnCommand(binary, args, { env });
    const child = yield* spawner.spawn(
      ChildProcess.make(launch.command, launch.args, {
        cwd,
        env,
        shell: launch.shell,
        stdin: "ignore",
        forceKillAfter: "1 second",
      }),
    );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        collectUint8StreamText({ stream: child.stdout, maxBytes: 64 * 1024 }),
        collectUint8StreamText({ stream: child.stderr, maxBytes: 64 * 1024 }),
        child.exitCode,
      ],
      { concurrency: "unbounded" },
    );
    return (
      exitCode === 0 &&
      !stdout.truncated &&
      !stderr.truncated &&
      !stdout.invalidUtf8 &&
      !stderr.invalidUtf8 &&
      (provider === "codex"
        ? stderr.text.trim() === "Logged in using ChatGPT"
        : Option.isSome(decodeClaudeStatus(stdout.text)))
    );
  },
  Effect.scoped,
  Effect.timeout("15 seconds"),
  Effect.orElseSucceed(() => false),
  (effect, input) =>
    effect.pipe(
      Effect.filterOrFail(
        Boolean,
        () =>
          new TextGenerationError({
            operation: "generateStructured",
            detail:
              input.provider === "codex"
                ? "Could not verify the Codex CLI login. Sign in with ChatGPT and refresh this provider."
                : "Could not verify the Claude Code login. Sign in with a Claude subscription and refresh this provider.",
          }),
      ),
    ),
);

export const MAX_SUBSCRIPTION_OUTPUT_BYTES = 8 * 1024 * 1024;

export const readSubscriptionOutput = Effect.fn("TextGeneration.readSubscriptionOutput")(function* <
  E,
>(stream: Stream.Stream<Uint8Array, E>) {
  const result = yield* collectUint8StreamText({
    stream,
    maxBytes: MAX_SUBSCRIPTION_OUTPUT_BYTES,
  }).pipe(
    Effect.mapError(
      (cause) =>
        new TextGenerationError({
          operation: "generateStructured",
          detail: "Failed to read the provider response.",
          cause,
        }),
    ),
  );
  if (result.truncated || result.invalidUtf8) {
    return yield* new TextGenerationError({
      operation: "generateStructured",
      detail: "The provider response was too large or invalid.",
    });
  }
  return result.text;
});
