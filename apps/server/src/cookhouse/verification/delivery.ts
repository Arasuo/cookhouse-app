import { type Content, type Run, type Task, agentFor, branch } from "../domain.ts";
import { REVIEW_FILE_CHARACTERS, type BrowserCheck, type Decision } from "../protocol.ts";
import { requireCondition } from "../safety.ts";
import { latestFiles } from "../settlement.ts";
import { isHtml } from "./artifactChecks.ts";
import { needsPrintLayout } from "./document.ts";
import { entryPage } from "./Verification.ts";

/**
 * A manager may hand off unchanged work by reference. Verify the versioned branch, including
 * its actual styles, scripts and data, overlaid with the current correction. The head owns the
 * whole tree and therefore runs these checks against exactly what the user will receive.
 */
export function assembleDelivery(
  run: Run,
  task: Task,
  decision: Decision,
  content: readonly Content[],
) {
  const owners = new Set(branch(run, agentFor(run, task)).map((member) => member.owner));
  const previous = latestFiles(run.artifacts).filter(
    (file) =>
      owners.has(file.author) ||
      task.revisionOf?.includes(file.id) ||
      task.dependencies.includes(file.taskId),
  );
  const updates = new Map(decision.files.map((file) => [file.path, file]));
  const files = previous.map((file) => {
    const update = updates.get(file.path);
    if (update) {
      updates.delete(file.path);
      return update;
    }
    const materialized = content.find((entry) => entry.id === file.id);
    requireCondition(
      materialized,
      "A saved file is missing. Restore it before integrating this work.",
    );
    return { path: file.path, content: materialized.body };
  });
  files.push(...updates.values());
  if (task.kind === "coordinate") {
    const characters = files.reduce((total, file) => total + file.content.length, 0);
    requireCondition(
      characters <= REVIEW_FILE_CHARACTERS,
      `The integrated files have ${characters} characters. Shorten them to ${REVIEW_FILE_CHARACTERS} in total so the independent reviewer can read the entire delivery.`,
    );
  }
  const submitted = decision.files.filter((file) => isHtml(file.path));
  const fallback = entryPage(submitted)?.path;
  const recipes = new Map<string, BrowserCheck[]>();
  for (const { page, ...step } of decision.checks) {
    const path = page.trim() || fallback;
    requireCondition(
      path && submitted.some((file) => file.path === path),
      "Each check must name the HTML file it starts on. Include that page in this handoff.",
    );
    const steps = recipes.get(path) ?? [];
    steps.push(step);
    recipes.set(path, steps);
  }
  // The unit of a browser test is a page and its assets. Joining two branches must
  // neither drop the second branch's recipe nor run it against the first branch's page.
  for (const file of previous) {
    if (file.browserChecks?.length && !recipes.has(file.path)) {
      recipes.set(file.path, [...file.browserChecks]);
    }
  }
  const supplied = [
    run.idea,
    ...run.messages.filter((message) => message.from === "human").map((message) => message.text),
  ].join("\n");
  return {
    files,
    recipes,
    ...(needsPrintLayout([supplied, task.goal, ...task.criteria].join("\n")) && { print: true }),
    ...(run.evidence.length && {
      research: { urls: run.evidence.map((source) => source.url), supplied },
    }),
  };
}
