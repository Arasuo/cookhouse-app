import type {
  ThreadStructure,
  ThreadStructureVisibleTurnItem,
} from "@t3tools/client-runtime/state/models";
import type { OrchestrationV2RunStatus } from "@t3tools/contracts";
import { msg } from "gt-react";

export const phaseNames = {
  setup: msg("Setting up"),
  planning: msg("Planning"),
  building: msg("Building"),
  checking: msg("Checking"),
  waiting: msg("Waiting"),
  ready: msg("Ready"),
  stopped: msg("Stopped"),
};

export type KitchenPhase = keyof typeof phaseNames;
export type WorkKind =
  | "plan"
  | "build"
  | "design"
  | "check"
  | "search"
  | "reply"
  | "wait"
  | "stop"
  | "team";

export function assignmentKind(title: string): WorkKind {
  if (/\b(test(s|ing)?|review|verify|quality|qa|checks?|validation|audit)\b/i.test(title))
    return "check";
  if (
    /\b(design|style|art|visuals?|draw|layout|ui|ux|theme|animation|sketch|icons?)\b/i.test(title)
  )
    return "design";
  if (/\b(research|find|investigate|explore|search|read|compare|analyze)\b/i.test(title))
    return "search";
  if (/\b(plan|strategy|scope|outline|spec|architecture)\b/i.test(title)) return "plan";
  return "build";
}

function isDesignFile(fileName: string) {
  return /\.(css|svg|scss|png|webp)$/i.test(fileName);
}

function isCheckCommand(input: string) {
  return /\b(test|check|lint|vitest|pytest|tsc|playwright|jest)\b/i.test(
    input?.slice(0, 200) ?? "",
  );
}

export function chefAction(rows: readonly ThreadStructureVisibleTurnItem[]) {
  for (let index = rows.length - 1; index >= 0; index--) {
    const { item, visibility } = rows[index]!;
    if (visibility === "inherited") continue;
    if (item.type === "user_message") break;
    if (item.status !== "running") continue;
    switch (item.type) {
      case "assistant_message":
        return msg("Writing");
      case "file_change":
        return isDesignFile(item.fileName) ? msg("Designing") : msg("Editing");
      case "command_execution":
        return isCheckCommand(item.input) ? msg("Testing") : phaseNames.building;
      case "file_search":
      case "web_search":
        return msg("Searching");
      case "todo_list":
      case "proposed_plan":
        return phaseNames.planning;
      case "subagent":
        return msg("Coordinating");
      default:
        return msg("Thinking");
    }
  }
  return msg("Thinking");
}

// Only the category reaches the drawing. A command name alone never proves a check passed.
export function recentWork(
  rows: readonly ThreadStructureVisibleTurnItem[],
  after = -1,
): WorkKind | null {
  for (let index = rows.length - 1; index > after; index--) {
    const { item, visibility } = rows[index]!;
    if (visibility === "inherited") continue;
    switch (item.type) {
      case "file_change":
        return isDesignFile(item.fileName) ? "design" : "build";
      case "file_search":
      case "web_search":
        return "search";
      case "command_execution":
        return isCheckCommand(item.input) ? "check" : "build";
      case "proposed_plan":
        return "plan";
      case "subagent":
        return "team";
      case "user_message":
        return null;
    }
  }
  return null;
}

export function kitchenProgress(input: {
  status: OrchestrationV2RunStatus | undefined;
  working: boolean;
  hasWorkers: boolean;
  pending: boolean;
  starting: boolean;
  work: WorkKind | null;
}): { phase: KitchenPhase; kind: WorkKind; active: boolean } {
  const { status, work } = input;
  if (input.pending || (status === "waiting" && !input.hasWorkers)) {
    return { phase: "waiting", kind: "wait", active: false };
  }
  if (input.starting || status === "preparing" || status === "starting" || status === "queued") {
    return { phase: "setup", kind: "plan", active: true };
  }
  if (input.hasWorkers || input.working || status === "running") {
    const kind = input.hasWorkers ? "team" : (work ?? "plan");
    return {
      phase:
        kind === "check"
          ? "checking"
          : kind === "plan" || kind === "search"
            ? "planning"
            : "building",
      kind,
      active: true,
    };
  }
  return status === "completed"
    ? { phase: "ready", kind: "reply", active: false }
    : { phase: "stopped", kind: "stop", active: false };
}

export function ideaFilter(projection: ThreadStructure | null) {
  const automatic = new Set(
    projection?.messages
      .filter(
        (message) =>
          message.delegatedCompletion || message.notification || message.createdBy === "agent",
      )
      .map((message) => message.id),
  );
  return ({ visibility, item }: ThreadStructureVisibleTurnItem) =>
    visibility !== "inherited" &&
    item.type === "user_message" &&
    !automatic.has(item.messageId) &&
    !item.senderThreadId &&
    !item.linkedSender &&
    !item.idleCompaction &&
    !item.scheduledTaskId &&
    !item.workflowScript;
}
