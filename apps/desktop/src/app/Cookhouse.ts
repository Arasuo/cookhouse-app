// oxlint-disable effecttsgo/node-builtin-import -- Electron needs its profile before the first event-loop turn and before the Effect runtime reads configuration.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const APP_ID = "com.arasuo.cookhouse";
export const DEV_APP_ID = "local.cookhouse.desktop";
export const HOME_DIRECTORY = ".cookhouse-app";
export const RELEASES_URL = "https://github.com/Arasuo/cookhouse-app/releases/latest";

export const backendEnvironment = (baseDir: string) => ({
  T3CODE_HOME: baseDir,
  T3CODE_TELEMETRY_ENABLED: "false",
  T3CODE_OTEL_SDK_DISABLED: "true",
  T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "false",
});

export function preparePackagedLaunch(home: string, env: NodeJS.ProcessEnv) {
  // Opening the app from a terminal inside another instance inherits its server and credentials.
  for (const key of Object.keys(env)) {
    if (/^(?:T3CODE_|T3_|VITE_)/i.test(key)) delete env[key];
  }
  const baseDir = NodePath.join(home, HOME_DIRECTORY);
  Object.assign(env, backendEnvironment(baseDir));
  env.T3CODE_DISABLE_AUTO_UPDATE = "true";

  const stateDir = NodePath.join(baseDir, "userdata");
  const profile = NodePath.join(baseDir, "electron");
  for (const directory of [baseDir, stateDir, profile]) {
    NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (NodeFS.lstatSync(directory).isSymbolicLink()) {
      throw new Error(`Cookhouse cannot use a linked profile directory at ${directory}.`);
    }
  }
  const database = NodePath.join(stateDir, "statev2.sqlite");
  const file = NodeFS.lstatSync(database, { throwIfNoEntry: false });
  if (file && (file.isSymbolicLink() || file.nlink > 1)) {
    throw new Error(`Cookhouse cannot use a linked database at ${database}.`);
  }
  if (!file) {
    // Two first launches can race before Electron takes its lock. Never replace existing settings.
    try {
      NodeFS.writeFileSync(
        NodePath.join(stateDir, "settings.json"),
        '{"defaultRuntimeMode":"auto-accept-edits"}\n',
        { flag: "wx", mode: 0o600 },
      );
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }
  }
}
