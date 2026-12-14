import * as NodeModule from "node:module";

import { parseUrl } from "@t3tools/shared/url";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { Browser, BrowserContext, CDPSession, Page } from "playwright-core";

import { NO_SANDBOX_SIGNATURE, SETUP_SUBCOMMAND } from "../../preview/PreviewBrowserHost.ts";
import type { BrowserCheck } from "../protocol.ts";
import {
  deliveredPath,
  extensionOf,
  isHtml,
  ORIGIN,
  quote,
  safeDecode,
  type ScriptKind,
  selectorLabel,
  snippet,
  urlFor,
} from "./artifactChecks.ts";
import { documentHtml } from "./document.ts";

// Playwright must load from disk; createRequire also finds it beside a Node SEA executable.
const requirePlaywright = NodeModule.createRequire(import.meta.url);

// Every name, IP literals and the proxy's own included, fails to resolve. Sockets that skip request
// interception, such as WebSockets, go to that unreachable proxy, and WebRTC may only use the proxy,
// which leaves it no UDP path. The sandbox stays on: never pass --no-sandbox here.
const LAUNCH_ARGS = [
  "--host-resolver-rules=MAP * ~NOTFOUND",
  "--proxy-server=socks5://cookhouse-offline.invalid:9",
  "--proxy-bypass-list=<-loopback>",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
  "--block-new-web-contents",
  "--disable-gpu",
  "--js-flags=--max-old-space-size=256",
];
const CONTEXT_OPTIONS = {
  acceptDownloads: false,
  serviceWorkers: "block",
  locale: "en-US",
  timezoneId: "UTC",
  reducedMotion: "reduce",
  viewport: { width: 1280, height: 800 },
} as const;
const LAUNCH_TIMEOUT_MS = 30_000;
const LOAD_TIMEOUT_MS = 10_000;
const STEP_TIMEOUT_MS = 5_000;
const STEP_OPTIONS = { timeout: STEP_TIMEOUT_MS };
const SETTLE = "200 millis";
const POLL = "100 millis";
const MAX_RECORDED = 5;

export class SandboxError extends Schema.TaggedError<SandboxError>()("SandboxError", {
  reason: Schema.Literals([
    "unloadable",
    "root",
    "sandbox",
    "libraries",
    "launch",
    "lost",
    "print",
  ]),
  cause: Schema.Defect(),
}) {
  override get message(): string {
    switch (this.reason) {
      case "unloadable":
        return "The browser automation library could not load.";
      case "root":
        return "The T3 server runs as root, where Chrome's sandbox cannot start. Run T3 as a non-root user; generated pages never run without the sandbox.";
      case "sandbox":
        return `This host blocks Chrome's sandbox. Run \`t3 ${SETUP_SUBCOMMAND}\` on the host once; generated pages never run without the sandbox.`;
      case "libraries":
        return `This host is missing libraries for T3's headless browser. Run \`t3 ${SETUP_SUBCOMMAND}\` on the host.`;
      case "launch":
        return "T3's sandboxed headless browser could not start.";
      case "lost":
        return "T3's sandboxed headless browser stopped responding.";
      case "print":
        return "The print layout could not be produced. Check for hidden print content or missing images and keep the document self-contained, under 50 pages and 6 MB.";
    }
  }
}

class StepFailed extends Schema.TaggedError<StepFailed>()("StepFailed", {
  reason: Schema.String,
}) {}

class ActionFailed extends Schema.TaggedError<ActionFailed>()("ActionFailed", {
  cause: Schema.Defect(),
}) {}

const ignore = () => undefined;

const launchReason = (cause: unknown) => {
  const message = cause instanceof Error ? cause.message : "";
  if (/running as root without --no-sandbox/i.test(message)) return "root";
  if (message.includes(NO_SANDBOX_SIGNATURE)) return "sandbox";
  if (/error while loading shared libraries/i.test(message)) return "libraries";
  return "launch";
};

const infra = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new SandboxError({ reason: "lost", cause }) });

const closeQuietly = (close: () => Promise<void>) =>
  Effect.promise(() => close().catch(ignore)).pipe(Effect.timeout("10 seconds"), Effect.ignore);

const launch = Effect.fnUntraced(function* (executable: string) {
  const { chromium } = yield* Effect.try({
    try: () => requirePlaywright("playwright-core") as typeof import("playwright-core"),
    catch: (cause) => new SandboxError({ reason: "unloadable", cause }),
  });
  return yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        chromium.launch({
          executablePath: executable,
          headless: true,
          chromiumSandbox: true,
          args: LAUNCH_ARGS,
          timeout: LAUNCH_TIMEOUT_MS,
        }),
      catch: (cause) => new SandboxError({ reason: launchReason(cause), cause }),
    }),
    (browser) => closeQuietly(() => browser.close()),
  );
});

const openContext = (browser: Browser) =>
  Effect.acquireRelease(
    infra(() => browser.newContext(CONTEXT_OPTIONS)),
    (context) => closeQuietly(() => context.close()),
  );

const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const listed = (items: Iterable<string>, limit: number) => {
  const all = [...items];
  const shown = all.slice(0, limit).map((item) => snippet(item, 100));
  return all.length > limit
    ? `${shown.join(", ")} and ${all.length - limit} more`
    : shown.join(", ");
};
const localPath = (url: string) =>
  url.startsWith(`${ORIGIN}/`) ? safeDecode(url.slice(ORIGIN.length + 1)) : url;

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  cjs: "text/javascript",
  json: "application/json",
  webmanifest: "application/manifest+json",
  geojson: "application/geo+json",
  map: "application/json",
  svg: "image/svg+xml",
  xml: "application/xml",
};
const contentType = (path: string) =>
  `${CONTENT_TYPES[extensionOf(path)] ?? "text/plain"}; charset=utf-8`;

interface Watch {
  readonly blocked: Set<string>;
  readonly missing: Set<string>;
  readonly errors: Array<string>;
  readonly dialogs: Array<string>;
  readonly console: Array<string>;
  readonly navigations: Array<string>;
  crashed: boolean;
  checking: boolean;
}

const requestedPath = (url: URL | null, watch: Watch) => {
  const path = deliveredPath(url);
  if (path === null) {
    watch.blocked.add(url ? `${url.protocol}//${url.host}${url.pathname}` : "an invalid URL");
  }
  return path;
};

/** Serves only this batch's files; every other request fails inside the browser and is recorded. */
const serve = (context: BrowserContext, files: ReadonlyMap<string, string>, watch: Watch) =>
  infra(() =>
    context.route("**/*", (route) => {
      const raw = route.request().url();
      const url = parseUrl(raw);
      const path = requestedPath(url, watch);
      if (path === null) {
        return route.abort("blockedbyclient").catch(ignore);
      }
      const body = files.get(path);
      if (body !== undefined) {
        return route.fulfill({ status: 200, contentType: contentType(path), body }).catch(ignore);
      }
      if (path !== "favicon.ico") watch.missing.add(path);
      return route.fulfill({ status: 404, contentType: "text/plain", body: "" }).catch(ignore);
    }),
  );

interface ExceptionDetails {
  readonly text: string;
  readonly url?: string;
  readonly lineNumber: number;
  readonly columnNumber: number;
  readonly exception?: { readonly description?: string; readonly value?: unknown };
  readonly stackTrace?: {
    readonly callFrames: ReadonlyArray<{
      readonly url: string;
      readonly lineNumber: number;
      readonly columnNumber: number;
    }>;
  };
}

const describeException = (details: ExceptionDetails) => {
  const thrown = details.exception;
  const headline =
    (thrown?.description ?? (thrown?.value === undefined ? details.text : String(thrown.value)))
      .split("\n", 1)[0]
      ?.replaceAll(`${ORIGIN}/`, "") ?? "";
  const frame = details.stackTrace?.callFrames[0];
  const url = frame?.url ?? details.url ?? "";
  const where = url.startsWith(`${ORIGIN}/`)
    ? ` at ${snippet(`${localPath(url)}:${(frame?.lineNumber ?? details.lineNumber) + 1}:${(frame?.columnNumber ?? details.columnNumber) + 1}`, 120)}`
    : "";
  const kind = details.text.includes("(in promise)") ? "unhandled rejection " : "";
  return `${kind}${snippet(headline, 160)}${where}`;
};

const openPage = Effect.fnUntraced(function* (context: BrowserContext, watch: Watch) {
  const page = yield* infra(() => context.newPage());
  page.on("dialog", (dialog) => {
    // Pressing OK keeps a prompt's default text, as it would for a person.
    const answer = dialog.defaultValue();
    if (watch.dialogs.length < MAX_RECORDED) {
      const answered = dialog.type() === "prompt" ? `, answered ${quote(answer)}` : "";
      watch.dialogs.push(`${dialog.type()} ${quote(dialog.message())}${answered}`);
    }
    void dialog.accept(answer).catch(ignore);
  });
  page.on("console", (message) => {
    const text = message.text();
    if (
      message.type() === "error" &&
      !text.startsWith("Failed to load resource") &&
      watch.console.length < MAX_RECORDED
    ) {
      watch.console.push(quote(text.replaceAll(`${ORIGIN}/`, ""), 160));
    }
  });
  page.on("crash", () => {
    watch.crashed = true;
  });
  const cdp = yield* infra(() => context.newCDPSession(page));
  cdp.on("Runtime.exceptionThrown", ({ exceptionDetails }) => {
    if (watch.errors.length < MAX_RECORDED) watch.errors.push(describeException(exceptionDetails));
  });
  // Unlike Playwright's framenavigated, this skips same-document routing and names blocked targets.
  cdp.on("Page.frameNavigated", ({ frame }) => {
    if (watch.checking && frame.parentId === undefined && watch.navigations.length < MAX_RECORDED) {
      watch.navigations.push(frame.unreachableUrl ?? frame.url);
    }
  });
  yield* infra(() => Promise.all([cdp.send("Runtime.enable"), cdp.send("Page.enable")]));
  return page;
});

const isTimeout = (cause: unknown) => cause instanceof Error && cause.name === "TimeoutError";
// Matched against Playwright's first line only: the call log quotes page markup.
const CRASHED =
  /\b(?:Target|[Pp]age) crashed|Target (?:page, context or browser )?(?:has been )?closed/;
const STEP_SECONDS = STEP_TIMEOUT_MS / 1000;
const STUCK = "the page stopped responding; a script may be stuck in an endless loop";
const playwrightReason = (headline: string) =>
  snippet(headline.replace(/^[\w.]+: (?:Error: )?/, "").replaceAll(`${ORIGIN}/`, ""), 160);

/** Turns Playwright's failure and call log into one short reason; page markup in the log stays clipped. */
const explain = (cause: unknown, check: BrowserCheck) => {
  const message = cause instanceof Error ? cause.message : String(cause);
  const headline = message.split("\n", 1)[0] ?? "";
  const log = message.slice(Math.max(0, message.indexOf("Call log:")));
  if (/strict mode violation/.test(headline)) {
    const count = /resolved to (\d+) elements/.exec(headline)?.[1] ?? "several";
    return `the selector matches ${count} elements; make it match exactly one`;
  }
  if (/while parsing (?:css )?selector|Unknown engine|is not a valid selector/.test(headline)) {
    return "the selector is not valid CSS";
  }
  if (CRASHED.test(headline))
    return "the page crashed or closed, possibly from using too much memory";
  if (/Node is not an <input>, <textarea> or <select> element/.test(headline)) {
    return "the element is not an input, textarea or select; use a text check for other elements";
  }
  if (/Element is not an <input>, <textarea>, <select> or \[contenteditable\]/.test(headline)) {
    return "the element cannot be typed into; target an input, textarea, select or contenteditable element";
  }
  if (!isTimeout(cause)) return playwrightReason(headline);
  if (!/resolved to/.test(log)) return `no element matches it within ${STEP_SECONDS} s`;
  const covering = /- (<.*?>)(?:[^\n]*?) intercepts pointer events/.exec(log)?.[1];
  if (covering !== undefined) {
    return `another element, ${snippet(covering, 80)}, covers it and would receive the click`;
  }
  if (/element is not visible/.test(log)) return "the element exists but is not visible";
  if (/element is not enabled/.test(log)) return "the element is disabled";
  if (/element is not editable/.test(log)) return "the element is read-only";
  if (/element is not stable/.test(log)) return "the element keeps moving";
  if (/did not find some options/.test(log)) {
    return `the select has no option whose value or label is ${quote(check.value)}`;
  }
  if (check.action === "visible") {
    const still = HIDDEN.test(check.value.trim()) ? "visible" : "hidden";
    return `the element is still ${still} after ${STEP_SECONDS} s`;
  }
  return `the step did not finish within ${STEP_SECONDS} s`;
};

const responsive = (page: Page) =>
  infra(() => page.evaluate("0")).pipe(
    Effect.timeoutOption("1 second"),
    Effect.map(Option.isSome),
    Effect.orElseSucceed(() => true),
  );

/** A timed-out step on a page that cannot even evaluate `0` means a script holds its only thread. */
const step = <A>(page: Page, check: BrowserCheck, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new ActionFailed({ cause }) }).pipe(
    Effect.catch(
      Effect.fnUntraced(function* ({ cause }) {
        const stuck = isTimeout(cause) && !(yield* responsive(page));
        return yield* new StepFailed({ reason: stuck ? STUCK : explain(cause, check) });
      }),
    ),
  );

/** Reads until the expectation holds or the step's time runs out, since apps often update after a frame or timer. */
const settle = Effect.fnUntraced(function* <A>(
  read: Effect.Effect<A, StepFailed>,
  done: (value: A) => boolean,
) {
  const deadline = (yield* Clock.currentTimeMillis) + STEP_TIMEOUT_MS;
  let value = yield* read;
  while (!done(value) && (yield* Clock.currentTimeMillis) < deadline) {
    yield* Effect.sleep(POLL);
    value = yield* read;
  }
  return value;
});

const normalize = (text: string) => text.replace(/\s+/g, " ").trim();
const UNCHECKED = /^(?:false|off|no|0|unchecked)$/i;
const HIDDEN = /^(?:false|hidden|no|0|off|not visible|invisible)$/i;

const fieldKind = (element: { readonly localName: string; readonly type?: unknown }) =>
  element.localName === "select"
    ? "select"
    : element.localName === "input" && (element.type === "checkbox" || element.type === "radio")
      ? "toggle"
      : element.localName === "input" || element.localName === "textarea"
        ? "field"
        : "other";

const describeCheck = (check: BrowserCheck) => {
  const target = selectorLabel(check.selector);
  switch (check.action) {
    case "fill":
      return `fill ${target} with ${quote(check.value)}`;
    case "click":
      return `click ${target}`;
    case "text":
      return `text of ${target} contains ${quote(check.value)}`;
    case "value":
      return `value of ${target} is ${quote(check.value)}`;
    case "visible":
      return `${target} is ${HIDDEN.test(check.value.trim()) ? "hidden" : "visible"}`;
  }
};

const runCheck = Effect.fnUntraced(function* (page: Page, check: BrowserCheck) {
  const locator = page.locator(check.selector);
  const target = selectorLabel(check.selector);
  const act = <A>(run: () => Promise<A>) => step(page, check, run);
  switch (check.action) {
    case "fill": {
      const kind = yield* act(() => locator.evaluate(fieldKind, undefined, STEP_OPTIONS));
      if (kind === "select") {
        yield* act(() => locator.selectOption(check.value, STEP_OPTIONS));
        return `Selected ${quote(check.value)} in ${target}`;
      }
      if (kind === "toggle") {
        const checked = !UNCHECKED.test(check.value.trim());
        yield* act(() => locator.setChecked(checked, STEP_OPTIONS));
        return `${checked ? "Checked" : "Unchecked"} ${target}`;
      }
      yield* act(() => locator.fill(check.value, STEP_OPTIONS));
      return `Filled ${target} with ${quote(check.value)}`;
    }
    case "click":
      yield* act(() => locator.click(STEP_OPTIONS));
      return `Clicked ${target}`;
    case "text": {
      const expected = normalize(check.value);
      const matches = (text: string) =>
        expected === "" ? normalize(text) === "" : normalize(text).includes(expected);
      // innerText falls back to textContent on hidden elements.
      const actual = yield* settle(
        act(async () => {
          const text = await locator.innerText(STEP_OPTIONS);
          return expected && matches(text) && !(await locator.isVisible()) ? null : text;
        }),
        (text) => text !== null && matches(text),
      );
      if (actual === null)
        return yield* new StepFailed({ reason: "the element is missing or hidden" });
      if (!matches(actual)) {
        const kind = yield* act(() => locator.evaluate(fieldKind, undefined, STEP_OPTIONS)).pipe(
          Effect.orElseSucceed(() => "other"),
        );
        const hint =
          kind === "other" ? "" : "; form fields hold their text as a value, so use a value check";
        return yield* new StepFailed({ reason: `it shows ${quote(actual, 160)}${hint}` });
      }
      return expected === "" ? `${target} has no text` : `${target} shows ${quote(check.value)}`;
    }
    case "value": {
      const actual = yield* settle(
        act(() => locator.inputValue(STEP_OPTIONS)),
        (value) => value === check.value,
      );
      if (actual !== check.value) {
        return yield* new StepFailed({ reason: `its value is ${quote(actual, 160)}` });
      }
      return `${target} has value ${quote(check.value)}`;
    }
    case "visible": {
      const hidden = HIDDEN.test(check.value.trim());
      yield* act(() => locator.waitFor({ state: hidden ? "hidden" : "visible", ...STEP_OPTIONS }));
      return `${target} is ${hidden ? "hidden" : "visible"}`;
    }
  }
});

const DocumentSummary = Schema.Struct({
  empty: Schema.Boolean,
  controls: Schema.Boolean,
  brokenImages: Schema.Number,
  resources: Schema.Array(Schema.String),
  links: Schema.Number,
  broken: Schema.Array(Schema.String),
});
const decodeDocumentSummary = Schema.decodeUnknownOption(DocumentSummary);
const DOCUMENT_SUMMARY = `(() => {
  const visible = (node) => node.checkVisibility({ opacityProperty: true, visibilityProperty: true });
  const text = document.body && visible(document.body) && document.body.innerText.trim();
  const media = [...document.querySelectorAll("img, svg, canvas, video, iframe, object, embed, input, textarea, select")]
    .some((node) => visible(node) && node.clientWidth && node.clientHeight);
  const images = [...document.images].filter((img) => visible(img) && (img.currentSrc || img.hasAttribute("src")));
  const resources = [...document.links].map((link) => link.href)
    .filter((url) => typeof url === "string" && url.startsWith(location.origin + "/"))
    .concat(images.map((img) => img.currentSrc || img.src).filter((url) => /^https?:/.test(url)));
  const targets = [...document.querySelectorAll('a[href^="#"]')]
    .map((link) => (link.getAttribute("href") ?? "").slice(1))
    .filter((id) => id !== "" && id.toLowerCase() !== "top");
  const exists = (id) => {
    let name = id;
    try { name = decodeURIComponent(id); } catch {}
    return document.getElementById(name) !== null || document.getElementsByName(name).length > 0;
  };
  return {
    empty: !text && !media,
    controls: [...document.querySelectorAll("button:enabled, input:enabled:not([readonly]), select:enabled, textarea:enabled:not([readonly])")].some(visible),
    brokenImages: images.filter((img) => img.complete && !img.naturalWidth).length,
    resources: [...new Set(resources)],
    links: targets.length,
    broken: [...new Set(targets.filter((id) => !exists(id)))].slice(0, 5),
  };
})()`;

const describeNavigation = (url: string) =>
  url.startsWith(`${ORIGIN}/`) ? localPath(url) : `${url} (blocked)`;

const evidence = (watch: Watch, includeErrors: boolean) =>
  [
    includeErrors && watch.errors.length > 0 ? `Uncaught errors: ${watch.errors.join("; ")}.` : "",
    watch.navigations.length > 0
      ? `The page navigated during the checks to ${listed(watch.navigations.map(describeNavigation), 3)}; a link, or a form submitted without preventDefault(), replaces the page.`
      : "",
    watch.dialogs.length > 0 ? `Dialogs shown: ${watch.dialogs.join("; ")}.` : "",
    watch.console.length > 0 ? `Console errors: ${watch.console.join("; ")}.` : "",
  ]
    .filter((part) => part !== "")
    .map((part) => ` ${part}`)
    .join("");

const loadReason = (cause: unknown) => {
  const headline = cause instanceof Error ? (cause.message.split("\n", 1)[0] ?? "") : "";
  if (CRASHED.test(headline))
    return "it crashed while loading, possibly from using too much memory";
  if (isTimeout(cause)) {
    return `it did not finish loading within ${LOAD_TIMEOUT_MS / 1000} s; a script may loop forever or wait on something that never arrives`;
  }
  return `it could not be opened: ${playwrightReason(headline)}`;
};

const newWatch = (): Watch => ({
  blocked: new Set(),
  missing: new Set(),
  errors: [],
  dialogs: [],
  console: [],
  navigations: [],
  crashed: false,
  checking: false,
});

// Print a fresh page before any test has edited its fields. Only Chromium's own bounded
// output is inspected here. Never use this page-count check to parse an uploaded PDF.
const renderPdf = Effect.fn("Verification.renderPdf")(function* (
  browser: Browser,
  files: ReadonlyMap<string, string>,
  path: string,
) {
  const context = yield* openContext(browser);
  const watch = newWatch();
  yield* serve(context, files, watch);
  const page = yield* openPage(context, watch);
  return yield* Effect.tryPromise({
    try: async () => {
      const content = files.get(path);
      if (!content) throw new Error("Missing document");
      if (isHtml(path)) {
        await page.goto(urlFor(path), { waitUntil: "load", timeout: LOAD_TIMEOUT_MS });
      } else {
        await page.setContent(documentHtml(path, content), {
          waitUntil: "load",
          timeout: LOAD_TIMEOUT_MS,
        });
      }
      await page.emulateMedia({ media: "print" });
      const summary = decodeDocumentSummary(await page.evaluate(DOCUMENT_SUMMARY));
      if (Option.isNone(summary) || summary.value.empty || summary.value.brokenImages) {
        throw new Error("Print layout is empty or has broken images");
      }
      const data = await page.pdf({
        format: "A4",
        printBackground: true,
        pageRanges: "1-50",
        tagged: true,
      });
      if (
        watch.crashed ||
        watch.blocked.size ||
        watch.missing.size ||
        watch.errors.length ||
        data.length > 6 * 1024 * 1024
      )
        throw new Error("Print job exceeds its limits or failed to load");
      const text = data.toString("latin1");
      const pages = text.match(/\/Type\s*\/Page\b/g)?.length ?? 0;
      if (
        pages < 1 ||
        pages >= 50 ||
        !text.startsWith("%PDF-") ||
        !Array.from(text.matchAll(/\/Type\s*\/Pages\b[^>]*?\/Count\s+(\d+)/g)).some(
          (match) => Number(match[1]) === pages,
        )
      )
        throw new Error("Print page count could not be verified");
      return { data, pages };
    },
    catch: (cause) => new SandboxError({ reason: "print", cause }),
  });
}, Effect.scoped);

export const printSandbox = Effect.fn("Verification.printSandbox")(function* (
  executable: string,
  files: ReadonlyMap<string, string>,
  path: string,
) {
  const browser = yield* launch(executable);
  return yield* renderPdf(browser, files, path);
}, Effect.scoped);

const checkPage = Effect.fn("Verification.page")(function* (
  browser: Browser,
  files: ReadonlyMap<string, string>,
  target: {
    readonly path: string;
    readonly interactive: boolean;
    readonly checks: ReadonlyArray<BrowserCheck>;
  },
) {
  const watch = newWatch();
  const checks: Array<string> = [];
  const problems: Array<string> = [];
  const context = yield* openContext(browser);
  yield* serve(context, files, watch);
  const page = yield* openPage(context, watch);
  const report = () => {
    if (watch.missing.size > 0) {
      problems.unshift(
        `requests ${listed(watch.missing, 5)}, which ${watch.missing.size === 1 ? "is" : "are"} not among the delivered files. Deliver ${watch.missing.size === 1 ? "it" : "them"} in this batch or inline the content.`,
      );
    }
    if (watch.blocked.size > 0) {
      problems.push(
        `Blocked requests outside the delivered files (pages run offline, so inline or remove them): ${listed(watch.blocked, 4)}.`,
      );
    }
    if (problems.length > 0) return { path: target.path, checks: [], problems };
    const loaded = target.interactive
      ? "Ran offline in sandboxed Chromium without uncaught errors"
      : "Rendered offline as a static document in sandboxed Chromium";
    return { path: target.path, checks: [loaded, ...checks], problems };
  };

  const loaded = yield* Effect.result(
    Effect.tryPromise({
      try: () => page.goto(urlFor(target.path), { waitUntil: "load", timeout: LOAD_TIMEOUT_MS }),
      catch: (cause) => new StepFailed({ reason: loadReason(cause) }),
    }),
  );
  yield* Effect.sleep(SETTLE);
  if (Result.isFailure(loaded) || watch.crashed || watch.errors.length > 0) {
    const reason = Result.isFailure(loaded)
      ? loaded.failure.reason
      : watch.crashed
        ? "it crashed while loading, possibly from using too much memory"
        : `it threw while loading: ${watch.errors.join("; ")}`;
    const skipped =
      target.checks.length === 0
        ? ""
        : target.checks.length === 1
          ? " The browser check did not run."
          : ` None of the ${target.checks.length} browser checks ran.`;
    problems.push(`${reason}.${skipped}${evidence(watch, false)}`);
    return report();
  }

  watch.checking = true;
  for (const [index, check] of target.checks.entries()) {
    const errorsBefore = watch.errors.length;
    const outcome = yield* Effect.result(runCheck(page, check));
    if (Result.isSuccess(outcome) && !watch.crashed && watch.errors.length === errorsBefore) {
      checks.push(outcome.success);
      continue;
    }
    const reason = Result.isFailure(outcome)
      ? outcome.failure.reason
      : watch.crashed
        ? "the page crashed, possibly from using too much memory"
        : `it threw ${watch.errors.slice(errorsBefore).join("; ")}`;
    const passed =
      index === 0 ? "" : index === 1 ? " Check 1 passed." : ` Checks 1-${index} passed.`;
    problems.push(
      `browser check ${index + 1} of ${target.checks.length} (${describeCheck(check)}) failed: ${reason}.${passed}${evidence(watch, Result.isFailure(outcome))}`,
    );
    return report();
  }

  if (target.checks.length > 0) {
    const errorsBefore = watch.errors.length;
    yield* Effect.sleep(SETTLE);
    if (watch.errors.length > errorsBefore) {
      problems.push(
        `threw after its browser checks finished: ${watch.errors.slice(errorsBefore).join("; ")}.${evidence(watch, false)}`,
      );
    }
  }
  if (watch.crashed) {
    problems.push("crashed after its browser checks finished.");
    return report();
  }
  // A recipe may generate the download links or images being delivered.
  const summary = yield* infra(() => page.evaluate(DOCUMENT_SUMMARY)).pipe(
    Effect.map(decodeDocumentSummary),
  );
  if (Option.isNone(summary)) {
    problems.push("could not inspect the rendered page.");
    return report();
  }
  const { empty, controls, brokenImages, resources, links, broken } = summary.value;
  for (const resource of resources) {
    const path = requestedPath(parseUrl(resource), watch);
    if (path !== null && !files.has(path)) watch.missing.add(path);
  }
  if (brokenImages && !watch.missing.size && !watch.blocked.size) {
    problems.push(
      `has ${plural(brokenImages, "image")} that could not be decoded. Use a valid image source.`,
    );
  }
  if (empty) {
    problems.push(
      "renders as an empty page; put the visible content inside <body> and make sure it is not hidden.",
    );
  }
  if (!target.interactive) {
    if (broken.length > 0) {
      problems.push(
        `has in-page links to missing targets: ${broken.map((id) => `#${snippet(id, 60)}`).join(", ")}. Add matching id attributes or fix the links.`,
      );
    } else if (links > 0) {
      checks.push(`In-page links resolve (${links})`);
    }
  }

  const last = target.checks.at(-1);
  if (
    target.interactive &&
    controls &&
    last &&
    !target.checks.some((step) => step.action === "click" || step.action === "fill")
  ) {
    problems.push(
      "has interactive controls but the checks never use them. Click or fill a control, then check the result.",
    );
  } else if (last?.action === "click" || last?.action === "fill") {
    problems.push(
      "has no observable expectation after the final action. Check text, value or visibility after exercising the page.",
    );
  }
  return report();
}, Effect.scoped);

const SyntaxProbe = Schema.Struct({
  message: Schema.String,
  line: Schema.Number,
  column: Schema.Number,
});
const decodeSyntaxProbe = Schema.decodeUnknownOption(SyntaxProbe);
const MODULE_MARKER = "cookhouse-syntax-probe";
// The first import can never resolve, so the module graph fails before any of its code runs;
// a syntax error is reported before resolution. The source is a JSON string, never markup.
const moduleProbe = (source: string) => `new Promise((resolve) => {
  const onError = (event) => {
    removeEventListener("error", onError);
    event.preventDefault();
    resolve({ message: String(event.message), line: event.lineno - 1, column: event.colno });
  };
  addEventListener("error", onError);
  const script = document.createElement("script");
  script.type = "module";
  script.textContent = ${JSON.stringify(`import "${MODULE_MARKER}";\n${source}`)};
  document.head.append(script);
})`;

interface SyntaxIssue {
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

const syntaxMessage = (text: string) =>
  snippet(
    (text.split("\n", 1)[0] ?? "")
      .replace(/^Uncaught /, "")
      .replace(/Failed to execute '[^']*' on '[^']*': /, ""),
    160,
  );

const compileClassic = Effect.fnUntraced(function* (
  cdp: CDPSession,
  source: string,
  commonjs: boolean,
) {
  const expression = commonjs
    ? `(function (exports, require, module, __filename, __dirname) {\n${source}\n})`
    : source;
  const compiled = yield* infra(() =>
    cdp.send("Runtime.compileScript", { expression, sourceURL: "", persistScript: false }),
  );
  const details = compiled.exceptionDetails;
  if (details === undefined) return null;
  return {
    line: details.lineNumber + (commonjs ? 0 : 1),
    column: details.columnNumber + 1,
    message: syntaxMessage(details.exception?.description ?? details.text),
  } satisfies SyntaxIssue;
});

const compileModule = Effect.fnUntraced(function* (cdp: CDPSession, source: string) {
  const evaluated = yield* infra(() =>
    cdp.send("Runtime.evaluate", {
      expression: moduleProbe(source),
      awaitPromise: true,
      returnByValue: true,
    }),
  ).pipe(Effect.timeoutOption(STEP_TIMEOUT_MS));
  const probe = Option.flatMap(evaluated, ({ result }) => decodeSyntaxProbe(result.value));
  if (Option.isNone(probe)) return undefined;
  if (probe.value.message.includes(MODULE_MARKER)) return null;
  return { ...probe.value, message: syntaxMessage(probe.value.message) } satisfies SyntaxIssue;
});

const MODULE_SYNTAX = /^\s*(?:import\s*[\w*{"']|export\s)/m;

const checkScript = Effect.fnUntraced(function* (
  cdp: CDPSession,
  script: { readonly path: string; readonly source: string; readonly kind: ScriptKind },
) {
  const pass = (check: string) => ({ path: script.path, checks: [check], problems: [] });
  const classic =
    script.kind === "module"
      ? undefined
      : yield* compileClassic(cdp, script.source, script.kind === "commonjs");
  if (classic === null) {
    return pass(
      script.kind === "commonjs"
        ? "Parses as a CommonJS module (syntax only, not run)"
        : "Parses as a classic script (syntax only, not run)",
    );
  }
  const module = script.kind === "commonjs" ? undefined : yield* compileModule(cdp, script.source);
  if (module === null) return pass("Parses as an ES module (syntax only, not run)");
  const issue =
    module !== undefined && (script.kind === "module" || MODULE_SYNTAX.test(script.source))
      ? module
      : (classic ?? module);
  return {
    path: script.path,
    checks: [],
    problems:
      issue === undefined
        ? []
        : [
            `has a JavaScript syntax error at line ${issue.line}, column ${issue.column}: ${issue.message}.`,
          ],
  };
});

/** Compiles without running: classic scripts through the inspector, modules through an unresolvable import. */
const checkScripts = Effect.fn("Verification.scripts")(function* (
  browser: Browser,
  scripts: ReadonlyArray<{
    readonly path: string;
    readonly source: string;
    readonly kind: ScriptKind;
  }>,
) {
  const context = yield* openContext(browser);
  yield* infra(() =>
    context.route("**/*", (route) => route.abort("blockedbyclient").catch(ignore)),
  );
  const page = yield* infra(() => context.newPage());
  const cdp = yield* infra(() => context.newCDPSession(page));
  yield* infra(() => cdp.send("Runtime.enable"));
  return yield* Effect.forEach(scripts, (script) => checkScript(cdp, script));
}, Effect.scoped);

/**
 * Runs generated pages and scripts in a sandboxed, offline Chromium. Pages see only this batch's
 * files; Node never runs or compiles generated code.
 */
export const runSandbox = Effect.fn("Verification.sandbox")(function* (input: {
  readonly executable: string;
  readonly files: ReadonlyMap<string, string>;
  readonly pages: ReadonlyArray<{
    readonly path: string;
    readonly interactive: boolean;
    readonly checks: ReadonlyArray<BrowserCheck>;
  }>;
  readonly scripts: ReadonlyArray<{ readonly path: string; readonly kind: ScriptKind }>;
  readonly printPaths: readonly string[];
}) {
  const browser = yield* launch(input.executable);
  const scripts =
    input.scripts.length === 0
      ? []
      : yield* checkScripts(
          browser,
          input.scripts.map((script) => ({
            ...script,
            source: input.files.get(script.path) ?? "",
          })),
        );
  const pages = yield* Effect.forEach(input.pages, (page) => checkPage(browser, input.files, page));
  const layouts = yield* Effect.forEach(input.printPaths, (path) =>
    renderPdf(browser, input.files, path).pipe(
      Effect.map(({ pages }) => ({
        path,
        checks: [`Chromium A4 print preview: ${plural(pages, "page")}`],
        problems: [],
      })),
      Effect.catchIf(
        (failure) => failure.reason === "print",
        (failure) => Effect.succeed({ path, checks: [], problems: [failure.message] }),
      ),
    ),
  );
  return [...scripts, ...pages, ...layouts];
}, Effect.scoped);
