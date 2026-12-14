import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as PreviewBrowser from "../../preview/PreviewBrowser.ts";
import type { BrowserCheck } from "../protocol.ts";
import { checkText, isHtml, runsScripts, scriptKind, snippet } from "./artifactChecks.ts";
import { printSandbox, runSandbox } from "./sandbox.ts";
import { checkMarkdownLinks, printable } from "./document.ts";

const MAX_FILES = 100;
const MAX_FILE_CHARS = 2_000_000;
const MAX_TOTAL_CHARS = 8_000_000;
const MAX_CHECKS = 40;
const MAX_SELECTOR_CHARS = 500;
const MAX_VALUE_CHARS = 2_000;
const MAX_PROBLEMS = 8;
const MAX_PROBLEM_CHARS = 600;
// Each run holds a whole browser, so only a few run at once and none runs unbounded.
const CONCURRENT_SANDBOXES = 2;
const SANDBOX_TIMEOUT = "2 minutes";

const bounded = (problems: ReadonlyArray<string>) => {
  const shown = problems
    .slice(0, MAX_PROBLEMS)
    .map((problem) => snippet(problem, MAX_PROBLEM_CHARS));
  const hidden = problems.length - shown.length;
  return hidden > 0
    ? [...shown, `${hidden} more problem${hidden === 1 ? "" : "s"} not shown.`]
    : shown;
};

/**
 * `defect` means the files fall short and a model can repair them from `message`.
 * `unavailable` means verification could not run, so nothing was judged.
 */
export class VerificationError extends Schema.TaggedError<VerificationError>()(
  "VerificationError",
  {
    kind: Schema.Literals(["defect", "unavailable"]),
    problems: Schema.Array(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  static defects(problems: ReadonlyArray<string>) {
    return new VerificationError({ kind: "defect", problems: bounded(problems) });
  }

  static unavailable(reason: string, cause: unknown) {
    return new VerificationError({ kind: "unavailable", problems: bounded([reason]), cause });
  }

  override get message(): string {
    const list = this.problems.map((problem) => `- ${problem}`).join("\n");
    return this.kind === "unavailable"
      ? `Verification could not run, so the files were not judged. Try again once this is resolved:\n${list}`
      : `Verification found problems. Fix them and deliver the corrected files:\n${list}`;
  }
}

export class Verification extends Context.Service<
  Verification,
  {
    /**
     * Each page is opened in a separate context with the same complete set of assets.
     * A single unnamed recipe starts on the shallowest index.html or the first HTML file.
     */
    readonly verify: (input: {
      readonly files: ReadonlyArray<{ readonly path: string; readonly content: string }>;
      readonly checks?: ReadonlyArray<BrowserCheck>;
      readonly recipes?: ReadonlyMap<string, ReadonlyArray<BrowserCheck>>;
      readonly print?: boolean;
      readonly research?: { readonly urls: readonly string[]; readonly supplied: string };
    }) => Effect.Effect<
      ReadonlyArray<{ readonly path: string; readonly checks: ReadonlyArray<string> }>,
      VerificationError
    >;
    readonly print: (
      files: ReadonlyMap<string, string>,
      path: string,
    ) => Effect.Effect<{ readonly data: Uint8Array; readonly pages: number }, VerificationError>;
  }
>()("t3/cookhouse/verification/Verification") {}

const label = (path: string) => snippet(path, 160);

const inputProblems = (
  files: ReadonlyArray<{ readonly path: string; readonly content: string }>,
  checks: ReadonlyArray<BrowserCheck>,
) => {
  const problems: Array<string> = [];
  if (files.length > MAX_FILES) {
    problems.push(`Deliver at most ${MAX_FILES} files per batch; this one has ${files.length}.`);
  }
  const seen = new Set<string>();
  let total = 0;
  for (const file of files) {
    if (seen.has(file.path)) {
      problems.push(`${label(file.path)}: appears more than once; deliver each path once.`);
    }
    seen.add(file.path);
    total += file.content.length;
    if (file.content.length > MAX_FILE_CHARS) {
      problems.push(
        `${label(file.path)}: is too large to verify; keep each file under ${MAX_FILE_CHARS / 1_000_000} million characters.`,
      );
    }
  }
  if (total > MAX_TOTAL_CHARS) {
    problems.push(
      `The batch is too large to verify; keep it under ${MAX_TOTAL_CHARS / 1_000_000} million characters.`,
    );
  }
  if (checks.length > MAX_CHECKS) {
    problems.push(`Use at most ${MAX_CHECKS} browser checks; ${checks.length} were supplied.`);
  }
  for (const [index, check] of checks.entries()) {
    if (check.selector.trim() === "") {
      problems.push(`Browser check ${index + 1} (${check.action}) has an empty selector.`);
    } else if (check.selector.length > MAX_SELECTOR_CHARS) {
      problems.push(
        `Browser check ${index + 1} has a selector longer than ${MAX_SELECTOR_CHARS} characters.`,
      );
    }
    if (check.value.length > MAX_VALUE_CHARS) {
      problems.push(
        `Browser check ${index + 1} has a value longer than ${MAX_VALUE_CHARS} characters.`,
      );
    }
  }
  return problems;
};

export const entryPage = <File extends { readonly path: string }>(pages: ReadonlyArray<File>) => {
  const depth = (path: string) => path.split("/").length;
  const indexes = pages
    .filter((page) => /(?:^|\/)index\.html?$/i.test(page.path))
    .toSorted((left, right) => depth(left.path) - depth(right.path));
  return indexes[0] ?? pages[0];
};

const make = Effect.gen(function* () {
  const previewBrowser = yield* PreviewBrowser.PreviewBrowser;
  const sandboxes = yield* Semaphore.make(CONCURRENT_SANDBOXES);
  const print = Effect.fn("Verification.print")(function* (
    files: ReadonlyMap<string, string>,
    path: string,
  ) {
    if (!printable(path) || !files.has(path))
      return yield* VerificationError.defects(["Select a Markdown, plain text or HTML document."]);
    const result = yield* previewBrowser.executable.pipe(
      Effect.flatMap((executable) =>
        sandboxes.withPermit(
          printSandbox(executable, files, path).pipe(Effect.timeoutOption("45 seconds")),
        ),
      ),
      Effect.mapError((error) => VerificationError.unavailable(error.message, error)),
    );
    if (Option.isNone(result))
      return yield* VerificationError.defects(["The print job took too long."]);
    return result.value;
  });

  const verify = Effect.fn("Verification.verify")(function* ({
    files,
    checks = [],
    recipes,
    print: printRequested,
    research,
  }: Parameters<Verification["Service"]["verify"]>[0]) {
    const invalid = inputProblems(files, checks);
    for (const [path, steps] of recipes ?? []) {
      if (!isHtml(path) || !files.some((file) => file.path === path))
        invalid.push("A browser recipe targets a missing HTML file.");
      invalid.push(...inputProblems([], steps));
    }
    if (invalid.length > 0) return yield* VerificationError.defects(invalid);

    const reports = new Map(
      files.map((file) => {
        const report = checkText(file.path, file.content);
        return [file.path, { checks: [...report.checks], problems: [...report.problems] }];
      }),
    );
    const general: Array<string> = [];
    const contents = new Map(files.map((file) => [file.path, file.content]));
    for (const file of files) {
      if (!/\.(?:md|markdown)$/i.test(file.path)) continue;
      const report = reports.get(file.path)!;
      const result = yield* Effect.try({
        try: () => checkMarkdownLinks(file, contents, research),
        catch: () => VerificationError.defects(["Simplify the Markdown links before delivery."]),
      });
      if (result.missingFiles.length) {
        report.problems.push(
          `links to missing files: ${result.missingFiles.slice(0, 5).map(label).join(", ")}. Deliver them or correct the links.`,
        );
      }
      if (result.missing.length > 0) {
        report.problems.push(
          `includes an unconfirmed link (${snippet(result.missing[0]!, 160)}). Retrieve it first or cite an exact URL from the evidence.`,
        );
      }
      if (result.matched > 0)
        report.checks.push(`Matched ${result.matched} linked source(s) to retrieved URLs`);
    }
    const printPaths = printRequested ? files.map((file) => file.path).filter(printable) : [];
    const html = files.filter((file) => isHtml(file.path));
    const entry = entryPage(html);
    const filled = (file: { readonly content: string }) => file.content.trim() !== "";
    const pages = html.filter(filled).map((file) => ({
      path: file.path,
      interactive: runsScripts(file.content),
      checks: recipes?.get(file.path) ?? (file === entry ? checks : []),
    }));
    const scripts = files.filter(filled).flatMap((file) => {
      const kind = scriptKind(file.path);
      return kind === null ? [] : [{ path: file.path, kind }];
    });

    if (entry === undefined && checks.length > 0) {
      general.push(
        "Browser checks were supplied, but no HTML page in this batch can run them. Deliver the page, such as index.html, with them.",
      );
    }
    for (const page of pages) {
      if (!page.interactive) continue;
      if (!page.checks.length) {
        reports
          .get(page.path)
          ?.problems.push(
            "runs JavaScript, but no browser checks were supplied. Add checks that exercise its main interaction: fill or click steps, then text, value or visible expectations, each with a CSS selector.",
          );
      }
    }

    let unavailable: VerificationError | undefined;
    if (pages.length > 0 || scripts.length > 0 || printPaths.length > 0) {
      const outcome = yield* Effect.result(
        previewBrowser.executable.pipe(
          Effect.flatMap((executable) =>
            sandboxes.withPermit(
              runSandbox({
                executable,
                files: contents,
                pages,
                scripts,
                printPaths,
              }).pipe(Effect.timeoutOption(SANDBOX_TIMEOUT)),
            ),
          ),
        ),
      );
      if (Result.isFailure(outcome)) {
        unavailable = VerificationError.unavailable(outcome.failure.message, outcome.failure);
      } else if (Option.isNone(outcome.success)) {
        general.push(
          `Browser verification did not finish within ${SANDBOX_TIMEOUT}. Pages must load and respond within seconds; deliver lighter or fewer pages.`,
        );
      } else {
        for (const found of outcome.success.value) {
          const report = reports.get(found.path);
          report?.checks.push(...found.checks);
          report?.problems.push(...found.problems);
        }
      }
    }

    const problems = [
      ...general,
      ...files.flatMap((file) =>
        (reports.get(file.path)?.problems ?? []).map(
          (problem) => `${label(file.path)}: ${problem}`,
        ),
      ),
    ];
    if (problems.length > 0) {
      return yield* VerificationError.defects(
        unavailable === undefined
          ? problems
          : [...problems, `Browser checks could not run: ${unavailable.problems.join(" ")}`],
      );
    }
    if (unavailable !== undefined) return yield* unavailable;
    return files.map((file) => ({ path: file.path, checks: reports.get(file.path)?.checks ?? [] }));
  });

  return Verification.of({ verify, print });
});

export const layer = Layer.effect(Verification, make);
