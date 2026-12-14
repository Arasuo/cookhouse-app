import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as Cookhouse from "./Cookhouse.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopConfig from "./DesktopConfig.ts";

const defaultInput = {
  dirname: "/repo/apps/desktop/dist-electron",
  homeDirectory: "/Users/alice",
  platform: "darwin",
  processArch: "arm64",
  appVersion: "0.0.22",
  appPath: "/Applications/T3 Code.app/Contents/Resources/app.asar",
  isPackaged: false,
  resourcesPath: "/Applications/T3 Code.app/Contents/Resources",
  runningUnderArm64Translation: false,
} satisfies DesktopEnvironment.MakeDesktopEnvironmentInput;

const layerEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) =>
  DesktopEnvironment.layer({
    ...defaultInput,
    ...overrides,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, NodePath.layerPosix, DesktopConfig.layerTest(env)),
    ),
  );

const makeEnvironment = (
  overrides: Partial<DesktopEnvironment.MakeDesktopEnvironmentInput> = {},
  env: Record<string, string | undefined> = {},
) => DesktopEnvironment.DesktopEnvironment.pipe(Effect.provide(layerEnvironment(overrides, env)));

describe("DesktopEnvironment", () => {
  it.effect("opens an isolated packaged profile even from a running T3 terminal", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const env: NodeJS.ProcessEnv = {
        T3CODE_HOME: path.join(home, ".t3"),
        T3CODE_PORT: "invalid",
        T3CODE_CLI_PATH: "/old/bin/t3",
        T3CODE_RELAY_URL: "https://relay.example",
        T3CODE_TELEMETRY_ENABLED: "true",
        T3CODE_DESKTOP_APP_USER_MODEL_ID: "com.t3tools.t3code",
        VITE_DEV_SERVER_URL: "http://localhost:5173",
        CODEX_HOME: path.join(home, ".codex"),
      };
      Cookhouse.preparePackagedLaunch(home, env);
      Cookhouse.preparePackagedLaunch(home, env);
      const layer = DesktopEnvironment.layer({
        ...defaultInput,
        homeDirectory: home,
        isPackaged: true,
      }).pipe(Layer.provide(DesktopConfig.layerTest(env)));
      const environment = yield* DesktopEnvironment.DesktopEnvironment.pipe(Effect.provide(layer));
      assert.equal(environment.stateDir, path.join(home, ".cookhouse-app", "userdata"));
      assert.deepEqual(JSON.parse(yield* fs.readFileString(environment.serverSettingsPath)), {
        defaultRuntimeMode: "auto-accept-edits",
      });
      const saved = '{"defaultRuntimeMode":"approval-required","telemetryEnabled":false}';
      yield* fs.writeFileString(environment.serverSettingsPath, saved);
      Cookhouse.preparePackagedLaunch(home, env);
      assert.equal(yield* fs.readFileString(environment.serverSettingsPath), saved);
      yield* fs.remove(environment.serverSettingsPath);
      yield* fs.writeFileString(path.join(environment.stateDir, "statev2.sqlite"), "existing");
      Cookhouse.preparePackagedLaunch(home, env);
      assert.isFalse(yield* fs.exists(environment.serverSettingsPath));
      assert.isTrue(yield* fs.exists(environment.appDataDirectory));
      assert.isFalse(yield* fs.exists(path.join(home, ".t3")));
      assert.equal(environment.appUserModelId, "com.arasuo.cookhouse");
      assert.isTrue(Option.isNone(environment.devServerUrl));
      assert.isTrue(Option.isNone(environment.configuredBackendPort));
      assert.equal(environment.defaultDesktopSettings.serverExposureMode, "local-only");
      assert.isFalse(environment.defaultDesktopSettings.tailscaleServeEnabled);
      assert.equal(env.T3CODE_HOME, environment.baseDir);
      assert.equal(env.T3CODE_TELEMETRY_ENABLED, "false");
      assert.equal(env.T3CODE_OTEL_SDK_DISABLED, "true");
      assert.isUndefined(env.T3CODE_CLI_PATH);
      assert.isUndefined(env.T3CODE_RELAY_URL);
      assert.equal(env.CODEX_HOME, path.join(home, ".codex"));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("refuses to share a database with another install", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const other = path.join(home, "other.sqlite");
      yield* fs.writeFileString(other, "existing data");
      Cookhouse.preparePackagedLaunch(home, {});
      yield* fs.link(other, path.join(home, ".cookhouse-app", "userdata", "statev2.sqlite"));
      assert.throws(() => Cookhouse.preparePackagedLaunch(home, {}));
      assert.equal(yield* fs.readFileString(other), "existing data");
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("uses the packaged Windows server sidecar as the backend root", () =>
    Effect.gen(function* () {
      const environment = yield* makeEnvironment({
        platform: "win32",
        isPackaged: true,
        appPath: "/install/resources/app.asar",
        resourcesPath: "/install/resources",
      });

      assert.equal(environment.appRoot, "/install/resources/app.asar");
      assert.equal(environment.serverRoot, "/install/resources/server.asar");
      assert.equal(
        environment.backendEntryPath,
        "/install/resources/server.asar/apps/server/dist/bin.mjs",
      );
      assert.equal(
        environment.clientAssetsDir,
        "/install/resources/server.asar/apps/server/dist/client",
      );
    }),
  );

  it.effect("keeps implicit development state separate from production state", () =>
    Effect.gen(function* () {
      const development = yield* makeEnvironment(
        {},
        { VITE_DEV_SERVER_URL: "http://localhost:5173" },
      );
      const production = yield* makeEnvironment();

      assert.equal(development.stateDir, "/Users/alice/.t3/dev");
      assert.equal(production.stateDir, "/Users/alice/.t3/userdata");
    }),
  );
});
