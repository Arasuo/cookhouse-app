// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-timers -- standalone script with no Effect runtime: spawns the packaged app, prints progress, uses plain deadlines
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import { chromium, type Browser, type Page } from "playwright-core";

const STEP_TIMEOUT_MS = 60_000;

const { values } = NodeUtil.parseArgs({
  options: {
    executable: { type: "string" },
    // An unpackaged app directory for a plain Electron executable, as PR CI runs it.
    app: { type: "string" },
    "artifacts-dir": { type: "string" },
  },
});
const executable = values.executable;
if (!executable)
  throw new Error(
    "Usage: smoke-desktop-app.ts --executable <app> [--app <dir>] [--artifacts-dir <dir>]",
  );
const artifactsDir = NodePath.resolve(values["artifacts-dir"] ?? "desktop-launch-check");

const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cookhouse-launch-"));
const profile = NodePath.join(home, ".cookhouse-app");

// Packaged builds turn off Electron's Node inspector fuse, so Playwright's `_electron.launch`
// (which attaches through `--inspect`) never connects. Chromium's DevTools port still works.
const waitForDevToolsEndpoint = (child: NodeChildProcess.ChildProcess) =>
  new Promise<string>((resolve, reject) => {
    let output = "";
    const onData = (chunk: Buffer) => {
      process.stderr.write(chunk);
      output += chunk.toString();
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(output);
      if (match?.[1]) {
        clearTimeout(timer);
        child.off("exit", onExit);
        resolve(match[1]);
      }
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      reject(new Error(`The app exited (code ${code}, signal ${signal}) before DevTools opened.`));
    };
    const onError = (error: Error) => {
      clearTimeout(timer);
      child.off("exit", onExit);
      reject(error);
    };
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      reject(new Error(`DevTools did not open within ${STEP_TIMEOUT_MS}ms.`));
    }, STEP_TIMEOUT_MS);
    child.stderr?.on("data", onData);
    child.once("exit", onExit);
    child.once("error", onError);
  });

let step = "launching the app";
let child: NodeChildProcess.ChildProcess | undefined;
let browser: Browser | undefined;
try {
  child = NodeChildProcess.spawn(
    executable,
    [
      ...(values.app ? [NodePath.resolve(values.app)] : []),
      "--lang=en-US",
      "--use-mock-keychain",
      "--remote-debugging-port=0",
    ],
    {
      stdio: ["ignore", "inherit", "pipe"],
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter(([key]) =>
            /^(path|homedrive|windir|systemroot|comspec|pathext|tmp|temp|tmpdir|shell|user|logname|username|display|wayland_display|xdg_runtime_dir|dbus_session_bus_address)$/i.test(
              key,
            ),
          ),
        ),
        LANG: "en_US.UTF-8",
        HOME: home,
        USERPROFILE: home,
        APPDATA: NodePath.join(home, "AppData/Roaming"),
        LOCALAPPDATA: NodePath.join(home, "AppData/Local"),
        XDG_CONFIG_HOME: NodePath.join(home, ".config"),
        XDG_DATA_HOME: NodePath.join(home, ".local/share"),
      },
    },
  );
  const endpoint = await waitForDevToolsEndpoint(child);
  browser = await chromium.connectOverCDP(endpoint, { timeout: STEP_TIMEOUT_MS });
  step = "waiting for the first window";
  const context = browser.contexts()[0];
  if (!context) throw new Error("The app exposed no browser context over DevTools.");
  const ready = Promise.withResolvers<Page>();
  const watch = (window: Page) => {
    void window
      .getByRole("button", { name: /^(Set up later|Open kitchen)$/ })
      .click({ trial: true, timeout: STEP_TIMEOUT_MS })
      .then(
        () => ready.resolve(window),
        () => {},
      );
  };
  context.on("page", watch);
  context.pages().forEach(watch);
  step = "checking provider setup";
  try {
    await Promise.race([
      ready.promise,
      NodeTimersPromises.setTimeout(STEP_TIMEOUT_MS, undefined, { ref: false }).then(() => {
        throw new Error("Provider setup did not appear.");
      }),
    ]);
    if (!NodeFS.existsSync(NodePath.join(profile, "userdata/statev2.sqlite"))) {
      throw new Error("Missing isolated Cookhouse profile.");
    }
  } catch (error) {
    try {
      NodeFS.mkdirSync(artifactsDir, { recursive: true });
      await context
        .pages()
        .at(-1)
        ?.screenshot({ path: NodePath.join(artifactsDir, "window.png"), timeout: 10_000 });
    } catch (artifactError) {
      console.error("Could not save the smoke check screenshot.", artifactError);
    }
    throw error;
  }
  console.log("Cookhouse opened with a fresh profile and working setup controls.");
} catch (error) {
  console.error(`Desktop launch check failed while ${step}.`);
  console.error(error instanceof Error ? error.message : error);
  try {
    NodeFS.mkdirSync(artifactsDir, { recursive: true });
    const logs = NodePath.join(profile, "userdata/logs");
    if (NodeFS.existsSync(logs)) {
      NodeFS.cpSync(logs, NodePath.join(artifactsDir, "logs"), { recursive: true });
      const serverLog = NodePath.join(logs, "server-child.log");
      if (NodeFS.existsSync(serverLog)) {
        console.error("\nLast backend output (server-child.log):");
        console.error(NodeFS.readFileSync(serverLog, "utf8").split("\n").slice(-20).join("\n"));
      }
    }
  } catch (artifactError) {
    console.error("Could not save smoke check artifacts.", artifactError);
  }
  process.exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  if (child?.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    // Let the app quit cleanly, but a hung app never does; kill it so the job does not wait.
    const exited = new Promise((resolve) => child?.once("exit", resolve));
    child.kill("SIGTERM");
    await Promise.race([exited, NodeTimersPromises.setTimeout(10_000, undefined, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
  NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
