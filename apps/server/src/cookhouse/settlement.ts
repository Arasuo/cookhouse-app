import {
  canonicalJsonDigest,
  type CookhouseArtifact,
  type CookhouseCalculation,
} from "@t3tools/contracts";
import { recruit, requestReview } from "./delegation.ts";
import {
  type Content,
  type Profile,
  type Run,
  type Task,
  activeMemory,
  agentFor,
  branch,
  children,
  event,
  failRun,
  resolved,
  block,
} from "./domain.ts";
import { canAnswerDirectly, type BrowserCheck, type Decision, type Verdict } from "./protocol.ts";
import type { Source } from "./research/Research.ts";
import { type Claim, stopAssignment, validClaim, wake } from "./scheduler.ts";
import { handOffHelp } from "./assistance.ts";
import { artifactPath, cleanText, requireCondition, requireSafe } from "./safety.ts";
import { learn } from "./routing.ts";

export interface CheckedFile {
  path: string;
  content: string;
  checks: readonly string[];
  digest: string;
  browserChecks?: readonly BrowserCheck[];
}
export type TurnResult =
  | {
      decision: Decision;
      files: readonly CheckedFile[];
      integration?: readonly { readonly path: string; readonly checks: readonly string[] }[];
      sources: readonly Source[];
      toolNotes: readonly string[];
      calculations?: readonly CookhouseCalculation[];
      documents?: readonly Content[];
    }
  | { verdict: Verdict }
  | { advice: string };

export function latestFiles(files: readonly CookhouseArtifact[]) {
  return files.filter(
    (item) => !files.some((next) => next.path === item.path && next.version > item.version),
  );
}

export function checkDecision(run: Run, task: Task, decision: Decision) {
  requireCondition(
    task.kind === "coordinate" || task.kind === "work",
    "This assignment can only return findings.",
  );
  const agent = agentFor(run, task);
  const encoded = JSON.stringify(decision);
  requireCondition(encoded.length <= 320_000, "Keep the response under 320,000 characters.");
  requireSafe(encoded);
  cleanText(decision.rationale, 1200);
  cleanText(decision.summary, 10_000);
  if (decision.action === "answer") {
    requireCondition(
      canAnswerDirectly(run, task) &&
        decision.strategy === "independent" &&
        decision.summary.length <= 600 &&
        !/(?:https?:\/\/|```)/i.test(decision.summary) &&
        !decision.messages.length &&
        !decision.notes.length,
      "Only a simple question can receive a short direct answer. Deliver substantial work for review.",
    );
  }
  requireCondition(
    decision.assignments.length <= 8 &&
      (decision.action === "delegate") === decision.assignments.length > 0,
    "Only delegation can create assignments. A delegation must include assignments.",
  );
  requireCondition(
    decision.action !== "delegate" ||
      (decision.strategy !== "independent" && agent.permissions.includes("delegate")),
    "Use the appropriate delegation strategy and stay within this branch’s permissions.",
  );
  requireCondition(
    decision.files.length === 0 ||
      (decision.action === "deliver" && agent.permissions.includes("publish")),
    "Files may only be published by an authorized delivery.",
  );
  requireCondition(
    decision.tools.length <= 3 && (decision.action === "tools") === decision.tools.length > 0,
    "Only a tools decision can run a batch of one to three tools.",
  );
  requireCondition(
    decision.notes.length <= 5 &&
      (!decision.notes.length || agent.permissions.includes("remember")),
    "Keep at most five authorized notes.",
  );
  requireCondition(
    decision.messages.length <= 5 &&
      (!decision.messages.length || agent.permissions.includes("message")),
    "Send only essential, authorized messages.",
  );
  requireCondition(
    decision.files.length <= 12 && decision.checks.length <= 40,
    "Submit at most 12 files and 40 browser steps total, including every click and fill.",
  );
  requireCondition(
    !decision.checks.length || decision.files.some((file) => /\.html?$/i.test(file.path)),
    "Browser checks require the HTML they exercise.",
  );
  const paths = new Set<string>();
  for (const file of decision.files) {
    const path = artifactPath(file.path);
    requireCondition(
      path === file.path && !paths.has(path.toLowerCase()),
      "Use distinct, normalized file names.",
    );
    paths.add(path.toLowerCase());
    requireSafe(file.content);
    requireCondition(
      file.content.trim().length > 0 &&
        !file.content.includes("\0") &&
        file.content.length <= 180_000,
      "Publish nonempty plain text up to 180,000 characters per file.",
    );
  }
}

function communicate(profile: Profile, run: Run, task: Task, decision: Decision, at: number) {
  for (const message of decision.messages) {
    const target = run.agents.find(
      (member) =>
        member.id === message.to ||
        run.tasks.some((peer) => peer.owner === member.id && peer.id === message.to),
    );
    requireCondition(
      target && target.id !== task.owner && target.permissions.includes("message"),
      "Use a colleague’s exact identifier for a message.",
    );
    const text = cleanText(message.text, 1500);
    if (
      run.messages.some(
        (other) => other.from === task.owner && other.to === target.id && other.text === text,
      )
    )
      continue;
    run.messages.push({
      id: `m${run.messages.length + 1}`,
      from: task.owner,
      to: target.id,
      kind: message.kind,
      taskId: task.id,
      text,
      at,
    });
    event(run, at, task, "message", `Sent a ${message.kind} to ${target.role}.`);
  }
  for (const note of decision.notes) {
    const text = cleanText(note.text, 1200);
    const existing = activeMemory([...profile.memory, ...run.notes]);
    if (existing.some((entry) => entry.text === text)) continue;
    const prior = existing.find((item) => item.id === note.supersedes);
    requireCondition(
      !note.supersedes ||
        (prior &&
          prior.author === task.owner &&
          prior.kind !== "verified" &&
          prior.scope === note.scope),
      "Only your own active notes in the same scope can be superseded.",
    );
    const evidence = note.evidence.filter(
      (id) =>
        run.artifacts.some((file) => file.id === id) ||
        run.evidence.some((source) => source.id === id),
    );
    run.notes.push({
      id: `${run.id}:n${run.notes.length + 1}`,
      objectiveId: run.id,
      author: task.owner,
      taskId: task.id,
      createdAt: at,
      text,
      kind: note.kind,
      scope: note.scope,
      evidence: evidence.slice(0, 10),
      supersedes: note.supersedes || null,
    });
    event(run, at, task, "memory", `Saved a ${note.scope} ${note.kind}.`);
  }
}

function publish(
  run: Run,
  task: Task,
  files: readonly CheckedFile[],
  at: number,
  writes: Content[],
) {
  const owners = new Set(branch(run, agentFor(run, task)).map((member) => member.owner));
  for (const file of files) {
    const path = artifactPath(file.path);
    const previous = run.artifacts.findLast(
      (item) => item.path.toLowerCase() === path.toLowerCase(),
    );
    requireCondition(
      !previous ||
        (previous.path === path &&
          (owners.has(previous.author) || task.revisionOf?.includes(previous.id))),
      `Another team owns ${path}. Choose a different name and let your manager integrate the results.`,
    );
    requireCondition(
      !run.artifacts.some(
        (other) =>
          other.path.toLowerCase().startsWith(path.toLowerCase() + "/") ||
          path.toLowerCase().startsWith(other.path.toLowerCase() + "/"),
      ),
      "A file and folder cannot share a name.",
    );
    if (previous?.digest === file.digest) continue;
    requireCondition(
      file.checks.length && file.digest.length === 64,
      "Every published file must pass independent format checks.",
    );
    const id = `${run.id}:f${run.artifacts.length + 1}`;
    const bytes = new TextEncoder().encode(file.content).length;
    requireCondition(
      run.artifacts.length < 150 &&
        bytes + run.artifacts.reduce((sum, item) => sum + item.bytes, 0) <= 4_000_000,
      "This objective reached its saved file limit.",
    );
    run.artifacts.push({
      id,
      path,
      version: (previous?.version ?? 0) + 1,
      digest: file.digest,
      taskId: task.id,
      author: task.owner,
      createdAt: at,
      checks: [...file.checks],
      ...(file.browserChecks && { browserChecks: file.browserChecks.map((step) => ({ ...step })) }),
      bytes,
      verified: false,
    });
    writes.push({ id, body: file.content });
    event(run, at, task, "published", `Saved ${path} · version ${(previous?.version ?? 0) + 1}.`);
  }
}

function finishRun(profile: Profile, run: Run, at: number) {
  const root = run.tasks[0]!;
  root.status = "completed";
  root.endedAt = at;
  for (const task of run.tasks) if (task.status === "completed") task.verified = true;
  for (const file of run.artifacts)
    file.verified = !run.artifacts.some(
      (other) => other.path === file.path && other.version > file.version,
    );
  run.status = "completed";
  run.result = root.summary;
  run.blocker = "";
  profile.memory.push(...run.notes.filter((note) => note.scope === "project"));
  const files = latestFiles(run.artifacts);
  profile.memory.push({
    id: `${run.id}:result`,
    objectiveId: run.id,
    taskId: root.id,
    author: root.owner,
    kind: "verified",
    scope: "project",
    createdAt: at,
    text: `${run.idea.slice(0, 300)}\n${root.summary.slice(0, 650)}\n${files
      .map((file) => `${file.path} (${file.id})`)
      .join(", ")
      .slice(0, 1000)}`,
    evidence: files.map((file) => file.id),
    supersedes: null,
  });
  learn(profile, run);
  event(run, at, root, "delivered", "The integrated result passed review.");
}

function review(profile: Profile, run: Run, task: Task, verdict: Verdict, at: number) {
  requireSafe(JSON.stringify(verdict));
  const root = run.tasks[0]!;
  requireCondition(
    task.kind === "review" && root.status === "waiting" && task.owner !== root.owner,
    "An independent reviewer must check the result.",
  );
  requireCondition(
    verdict.findings.length > 0 &&
      verdict.findings.length <= 20 &&
      verdict.corrections.length <= 12,
    "Report a concise finding for each success criterion.",
  );
  const missing = root.criteria.filter(
    (criterion) =>
      !verdict.findings.some((finding) => finding.criterion.trim() === criterion.trim()),
  );
  const findings = verdict.findings.map(
    (finding) => `${cleanText(finding.criterion, 700)} · ${cleanText(finding.evidence, 1500)}`,
  );
  const corrections = verdict.corrections.map((change) => cleanText(change, 1500));
  const passed =
    verdict.passed &&
    !missing.length &&
    verdict.findings.every((finding) => finding.met) &&
    !corrections.length;
  if (missing.length) {
    requireCondition(
      !verdict.passed,
      "Address every original success criterion using its exact wording.",
    );
    corrections.push(`Unverified criteria: ${missing.join(", ")}`);
  }
  task.status = "completed";
  task.endedAt = at;
  task.summary = findings.join("\n");
  task.verified = passed;
  run.reviews.push({ taskId: task.id, at, passed, findings: [...findings, ...corrections] });
  run.messages.push({
    id: `m${run.messages.length + 1}`,
    from: task.owner,
    to: root.owner,
    at,
    kind: "review",
    taskId: task.id,
    text: (passed ? findings : [...corrections, ...findings]).join("\n").slice(0, 4000),
  });
  if (passed) {
    event(run, at, task, "verified", `Checked ${findings.length} acceptance criteria.`);
    finishRun(profile, run, at);
    return;
  }
  const delivery = root.attempts.at(-1);
  if (delivery) {
    delivery.outcome = "rejected";
    delivery.detail = "Independent verification requested changes.";
  }
  event(run, at, task, "rejected", "Review found gaps. The head chef is revising the result.");
  root.failures++;
  root.feedback = `Fix the following issues, then deliver again: ${[...corrections, ...findings].join("\n").slice(0, 5000)}`;
  if (root.failures > run.policy.retries) {
    failRun(
      run,
      at,
      "The result did not pass review within the retry limit. Inspect the saved drafts and review findings.",
    );
    return;
  }
  root.status = "queued";
}

export function settle(profile: Profile, run: Run, claim: Claim, result: TurnResult, at: number) {
  const writes: Content[] = [];
  const current = validClaim(run, claim);
  if (!current) return writes;
  const { task, attempt } = current;
  if (at >= claim.deadline) {
    if (task.kind === "assist") {
      attempt.outcome = "interrupted";
      attempt.endedAt = at;
      stopAssignment(run, task, at, "The time allocated for help ended.");
      return writes;
    }
    failRun(run, at, "Time ran out before the result could be accepted.");
    return writes;
  }
  attempt.endedAt = at;
  attempt.outcome = "accepted";
  task.feedback = "";
  if ("advice" in result) {
    handOffHelp(run, task, result.advice, at);
    attempt.detail = "Sent a contribution to the receiving team.";
    wake(run, at);
    return writes;
  }
  if ("verdict" in result) {
    attempt.detail = "Evaluated the integrated result.";
    review(profile, run, task, result.verdict, at);
    return writes;
  }
  requireCondition(task.kind !== "review", "Reviewers can only issue verdicts.");
  const { decision } = result;
  checkDecision(run, task, decision);
  if (!task.criteria.length && decision.action !== "blocked") {
    task.criteria =
      decision.action === "answer"
        ? [task.goal]
        : decision.criteria.slice(0, 10).map((item) => cleanText(item, 550));
    requireCondition(task.criteria.length, "Define acceptance criteria before proceeding.");
  }
  task.summary = cleanText(decision.summary, 10_000);
  attempt.detail = `${decision.strategy} · ${decision.rationale.slice(0, 500)}`;
  event(run, at, task, "decision", attempt.detail);
  requireCondition(
    result.files.length === decision.files.length &&
      result.files.every(
        (file, index) =>
          file.content === decision.files[index]?.content &&
          file.path === decision.files[index]?.path,
      ),
    "The checked files don’t match the submitted batch.",
  );
  publish(run, task, result.files, at, writes);
  for (const source of result.sources) {
    requireSafe(source.text);
    requireSafe(source.url);
    requireSafe(source.title);
    if (
      run.evidence.some(
        (item) => item.taskId === task.id && item.url === source.url && item.title === source.title,
      )
    )
      continue;
    requireCondition(
      run.evidence.length < 100,
      "The research limit was reached. Work from the available sources.",
    );
    const id = `${run.id}:s${run.evidence.length + 1}`;
    run.evidence.push({
      id,
      taskId: task.id,
      url: source.url,
      title: source.title,
      retrievedAt: source.retrievedAt,
    });
    writes.push({ id, body: source.text });
    event(run, at, task, "research", source.title);
  }
  communicate(profile, run, task, decision, at);
  switch (decision.action) {
    case "answer":
      requireCondition(
        !result.sources.length && !result.files.length && !result.toolNotes.length,
        "An answer cannot contain deliverables or tool results.",
      );
      task.status = "completed";
      task.endedAt = at;
      run.status = "completed";
      run.result = task.summary;
      event(
        run,
        at,
        task,
        "completed",
        "The head chef answered directly without independent review.",
      );
      break;
    case "delegate":
      recruit(run, task, decision.assignments, at);
      break;
    case "tools": {
      // A single version per objective. Concurrent readers consume the first committed
      // copy, so later calculations and the final review always see the same input.
      for (const doc of result.documents ?? []) {
        const approved = run.policy.resources?.find((item) => item.id === doc.id);
        requireCondition(
          approved &&
            agentFor(run, task).permissions.includes("remember") &&
            profile.policy.resources?.some((item) => item.id === doc.id),
          "Permission for this connected document changed before it could be saved.",
        );
        if (run.references?.some((item) => item.resourceId === doc.id)) continue;
        requireSafe(doc.body);
        const bytes = new TextEncoder().encode(doc.body).length;
        requireCondition(bytes > 0 && bytes <= 64 * 1024, "Use a document of at most 64 KB.");
        const id = `${run.id}:input${(run.references?.length ?? 0) + 1}`;
        let name = approved.name;
        for (
          let n = 2;
          run.references?.some((item) => item.name.toLowerCase() === name.toLowerCase());
          n++
        )
          name = `${n}-${approved.name}`;
        (run.references ??= []).push({ id, name, bytes, via: approved.via, resourceId: doc.id });
        writes.push({ id, body: doc.body });
        event(run, at, task, "message", `Read ${name} from ${approved.via}.`);
      }
      for (const proof of result.calculations ?? []) {
        requireCondition(
          proof.taskId === task.id && (run.calculations?.length ?? 0) < 60,
          "Use the saved calculations. The calculation limit for this objective was reached.",
        );
        (run.calculations ??= []).push({ ...proof });
        event(
          run,
          at,
          task,
          "calculation",
          proof.tool === "table" ? "Checked an attached table." : "Calculated a result.",
        );
      }
      const signature = canonicalJsonDigest(decision.tools);
      requireCondition(
        !task.attempts.slice(0, -1).some((prior) => prior.detail.endsWith(signature)),
        "A tool call was repeated. Use existing evidence or change the request.",
      );
      attempt.detail += ` · ${signature}`;
      task.feedback = result.toolNotes.join("\n").slice(0, 37_000);
      task.status = "queued";
      break;
    }
    case "blocked": {
      task.feedback = task.summary;
      task.status = "blocked";
      task.endedAt = at;
      if (task.kind === "coordinate") block(run, at, task.summary);
      else event(run, at, task, "blocked", task.summary);
      break;
    }
    case "deliver": {
      requireCondition(
        children(run, task).every((child) => child.kind === "review" || resolved(run, child)),
        "Resolve every failed or blocked assignment by reassigning its id before delivering.",
      );
      if (task.kind === "coordinate") {
        if (result.integration) {
          const current = latestFiles(run.artifacts);
          requireCondition(
            current.length === result.integration.length,
            "Check the entire delivery before review.",
          );
          for (const artifact of run.artifacts) {
            if (!current.some((item) => item.id === artifact.id)) continue;
            const report = result.integration.find((entry) => entry.path === artifact.path);
            requireCondition(
              report?.checks.length,
              "A file in the final delivery has no verification evidence.",
            );
            artifact.checks = [...report.checks];
          }
          if (current.length)
            event(
              run,
              at,
              task,
              "verified",
              "The integrated files passed their format and execution checks.",
            );
        }
        requestReview(run, task, at);
      } else {
        task.status = "completed";
        task.endedAt = at;
        const parent = agentFor(run, task).parentId!;
        run.messages.push({
          id: `m${run.messages.length + 1}`,
          from: task.owner,
          to: parent,
          taskId: task.id,
          at,
          kind: "handoff",
          text: task.summary.slice(0, 2000),
        });
        event(run, at, task, "completed", task.summary);
      }
      break;
    }
  }
  wake(run, at);
  return writes;
}
