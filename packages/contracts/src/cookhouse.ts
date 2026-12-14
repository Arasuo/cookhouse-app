import * as Schema from "effect/Schema";
import { NonNegativeInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

const text = (limit: number) => TrimmedNonEmptyString.check(Schema.isMaxLength(limit));
const count = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }));
const Id = text(160);
export const COOKHOUSE_REFERENCE_FILE_LIMIT = 4;
export const COOKHOUSE_REFERENCE_BYTE_LIMIT = 256 * 1024;
const ReferenceInput = Schema.Struct({
  name: text(160),
  content: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(COOKHOUSE_REFERENCE_BYTE_LIMIT),
  ),
});
export type CookhouseReferenceInput = typeof ReferenceInput.Type;
const Reference = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  bytes: NonNegativeInt,
  resourceId: Schema.optionalKey(Id),
  via: Schema.optionalKey(Id),
});
// Only project-bound fingerprints and display labels cross the wire. The resource URI,
// complete server URL, headers and OAuth tokens stay on the server.
const Resource = Schema.Struct({ id: Id, server: Id, name: Id, via: Id });
export type CookhouseResource = typeof Resource.Type;
export const CookhouseCatalogInput = Schema.Struct({
  projectId: ProjectId,
  server: Schema.optionalKey(Id),
});
export type CookhouseCatalogInput = typeof CookhouseCatalogInput.Type;
export const CookhouseCatalog = Schema.Struct({
  servers: Schema.Array(Schema.Struct({ id: Id, name: Id, host: Schema.String })),
  resources: Schema.Array(Resource),
});
export type CookhouseCatalog = typeof CookhouseCatalog.Type;
const Calculation = Schema.Struct({
  taskId: Schema.String,
  at: Schema.Number,
  tool: Schema.Literals(["calculate", "table"]),
  input: Schema.String,
  result: Schema.String,
});
export type CookhouseCalculation = typeof Calculation.Type;
const Model = Schema.Struct({ instanceId: ProviderInstanceId, model: text(256) });
export type CookhouseModel = typeof Model.Type;

export const CookhouseCandidate = Schema.Struct({
  ...Model.fields,
  provider: Schema.String,
  label: Schema.String,
  isDefault: Schema.Boolean,
  rank: Schema.Number,
  contextWindow: Schema.NullOr(Schema.Number),
  available: Schema.Boolean,
  reason: Schema.NullOr(Schema.String),
});
export type CookhouseCandidate = typeof CookhouseCandidate.Type;

export const CookhousePolicy = Schema.Struct({
  concurrency: count(1, 8),
  maxAgents: count(1, 48),
  maxDepth: count(0, 6),
  maxCalls: count(1, 160),
  retries: count(0, 4),
  minutes: count(1, 240),
  maxTokens: Schema.NullOr(count(1, 10_000_000)),
  maxCostMicros: Schema.NullOr(count(0, 1_000_000_000)),
  research: Schema.Boolean,
  resources: Schema.optionalKey(Schema.Array(Resource).check(Schema.isMaxLength(4))),
  allowFallback: Schema.Boolean,
  allowedProviders: Schema.Array(ProviderInstanceId).check(Schema.isMaxLength(64)),
  preferred: Schema.NullOr(Model),
  overrides: Schema.Array(Schema.Struct({ role: text(120), selection: Model })).check(
    Schema.isMaxLength(50),
  ),
});
export type CookhousePolicy = typeof CookhousePolicy.Type;

export const DEFAULT_COOKHOUSE_POLICY: CookhousePolicy = {
  concurrency: 3,
  maxAgents: 18,
  maxDepth: 4,
  maxCalls: 48,
  retries: 2,
  minutes: 45,
  maxTokens: null,
  maxCostMicros: null,
  research: true,
  allowFallback: true,
  allowedProviders: [],
  preferred: null,
  overrides: [],
};

const TaskStatus = Schema.Literals([
  "queued",
  "running",
  "waiting",
  "completed",
  "blocked",
  "failed",
  "cancelled",
]);
const ObjectiveStatus = Schema.Literals([
  "running",
  "paused",
  "blocked",
  "completed",
  "cancelled",
  "failed",
]);
const Permission = Schema.Literals([
  "delegate",
  "publish",
  "research",
  "message",
  "remember",
  "review",
]);
export type CookhousePermission = typeof Permission.Type;

const Attempt = Schema.Struct({
  id: Schema.String,
  startedAt: Schema.Number,
  endedAt: Schema.NullOr(Schema.Number),
  selection: Model,
  provider: Schema.String,
  outcome: Schema.Literals(["running", "accepted", "rejected", "interrupted", "error"]),
  tokens: Schema.NullOr(NonNegativeInt),
  costMicros: Schema.NullOr(NonNegativeInt),
  detail: Schema.String,
});
export type CookhouseAttempt = typeof Attempt.Type;

const Limits = Schema.Struct({
  agents: Schema.Int,
  calls: Schema.Int,
  concurrency: Schema.Int,
  depth: Schema.Int,
  retries: Schema.Int,
  deadline: Schema.Number,
});
export type CookhouseLimits = typeof Limits.Type;

const Agent = Schema.Struct({
  id: Schema.String,
  chefKey: Schema.optionalKey(Schema.String),
  parentId: Schema.NullOr(Schema.String),
  role: Schema.String,
  depth: Schema.Int,
  permissions: Schema.Array(Permission),
  limits: Limits,
  override: Schema.NullOr(Model),
  createdAt: Schema.Number,
});
export type CookhouseAgent = typeof Agent.Type;

const Task = Schema.Struct({
  id: Schema.String,
  owner: Schema.String,
  goal: Schema.String,
  criteria: Schema.Array(Schema.String),
  outputs: Schema.Array(Schema.String),
  category: Schema.String,
  dependencies: Schema.Array(Schema.String),
  revisionOf: Schema.optionalKey(Schema.Array(Schema.String)),
  priority: Schema.Int,
  status: TaskStatus,
  kind: Schema.Literals(["coordinate", "work", "assist", "review"]),
  assists: Schema.optionalKey(Schema.String),
  summary: Schema.String,
  feedback: Schema.String,
  failures: Schema.Int,
  attempts: Schema.Array(Attempt),
  createdAt: Schema.Number,
  endedAt: Schema.NullOr(Schema.Number),
  replaces: Schema.NullOr(Schema.String),
  verified: Schema.Boolean,
});
export type CookhouseTask = typeof Task.Type;

export const CookhouseBrowserCheck = Schema.Struct({
  action: Schema.Literals(["fill", "click", "text", "value", "visible"]),
  selector: Schema.String,
  value: Schema.String,
});

// Both the publisher and a browser assembling an archive need portable relative names.
export function isCookhouseFilePath(path: string) {
  const segments = path.split("/");
  return (
    path.length <= 240 &&
    path === path.normalize("NFC") &&
    segments.length <= 12 &&
    segments.every(
      (part) =>
        /^[\p{L}\p{N}_-][\p{L}\p{N}_. ()-]{0,99}$/u.test(part) &&
        !/[. ]$/.test(part) &&
        !/^(?:aux|con|prn|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(part) &&
        !/\.(?:lnk|url|desktop|command|exe|app|bat|cmd|ps1|scf|reg|vbs|mobileconfig|pem|key|p12)$/i.test(
          part,
        ),
    )
  );
}

const Artifact = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  taskId: Schema.String,
  author: Schema.String,
  version: Schema.Int,
  digest: Schema.String,
  bytes: NonNegativeInt,
  createdAt: Schema.Number,
  checks: Schema.Array(Schema.String),
  browserChecks: Schema.optionalKey(Schema.Array(CookhouseBrowserCheck)),
  verified: Schema.Boolean,
});
export type CookhouseArtifact = typeof Artifact.Type;

const Evidence = Schema.Struct({
  id: Schema.String,
  url: Schema.String,
  title: Schema.String,
  taskId: Schema.String,
  retrievedAt: Schema.String,
});
export type CookhouseEvidence = typeof Evidence.Type;

const Memory = Schema.Struct({
  id: Schema.String,
  objectiveId: Schema.String,
  taskId: Schema.String,
  author: Schema.String,
  text: Schema.String,
  kind: Schema.Literals([
    "assumption",
    "observation",
    "decision",
    "lesson",
    "preference",
    "verified",
  ]),
  scope: Schema.Literals(["project", "objective", "branch"]),
  evidence: Schema.Array(Schema.String),
  createdAt: Schema.Number,
  supersedes: Schema.NullOr(Schema.String),
});
export type CookhouseMemory = typeof Memory.Type;

const Message = Schema.Struct({
  id: Schema.String,
  from: Schema.String,
  to: Schema.String,
  taskId: Schema.String,
  at: Schema.Number,
  kind: Schema.Literals([
    "assignment",
    "finding",
    "help",
    "blocker",
    "review",
    "handoff",
    "steer",
    "reply",
  ]),
  text: Schema.String,
});
export type CookhouseMessage = typeof Message.Type;

const KitchenEvent = Schema.Struct({
  number: Schema.Int,
  at: Schema.Number,
  taskId: Schema.NullOr(Schema.String),
  type: Schema.Literals([
    "objective",
    "department",
    "recruited",
    "assisting",
    "decision",
    "dependency",
    "started",
    "waiting",
    "published",
    "research",
    "calculation",
    "memory",
    "message",
    "verified",
    "rejected",
    "retry",
    "blocked",
    "failed",
    "paused",
    "resumed",
    "cancelled",
    "recovered",
    "reassigned",
    "completed",
    "delivered",
    "policy",
  ]),
  detail: Schema.String,
});
export type CookhouseEvent = typeof KitchenEvent.Type;

const RunSummary = Schema.Struct({
  id: Schema.String,
  idea: Schema.String,
  status: ObjectiveStatus,
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
});
export type CookhouseRunSummary = typeof RunSummary.Type;

const Review = Schema.Struct({
  taskId: Schema.String,
  at: Schema.Number,
  passed: Schema.Boolean,
  findings: Schema.Array(Schema.String),
});
export const CookhouseRun = Schema.Struct({
  ...RunSummary.fields,
  projectId: ProjectId,
  policy: CookhousePolicy,
  agents: Schema.Array(Agent),
  tasks: Schema.Array(Task),
  messages: Schema.Array(Message),
  artifacts: Schema.Array(Artifact),
  evidence: Schema.Array(Evidence),
  events: Schema.Array(KitchenEvent),
  reviews: Schema.Array(Review),
  notes: Schema.Array(Memory),
  references: Schema.optionalKey(Schema.Array(Reference)),
  calculations: Schema.optionalKey(Schema.Array(Calculation)),
  result: Schema.String,
  blocker: Schema.String,
  waitingForProvider: Schema.optionalKey(Schema.String),
  pausedAt: Schema.NullOr(Schema.Number),
});
export type CookhouseRun = typeof CookhouseRun.Type;

const RecordOfWork = Schema.Struct({
  ...Model.fields,
  category: Schema.String,
  successes: NonNegativeInt,
  failures: NonNegativeInt,
  durationMs: NonNegativeInt,
  tokens: Schema.NullOr(NonNegativeInt),
  costMicros: Schema.NullOr(NonNegativeInt),
  recovered: NonNegativeInt,
  delegated: NonNegativeInt,
});
export type CookhouseRecord = typeof RecordOfWork.Type;
export const CookhouseProfile = Schema.Struct({
  coordinatorId: Schema.String,
  policy: CookhousePolicy,
  memory: Schema.Array(Memory),
  performance: Schema.Array(RecordOfWork),
});
export type CookhouseProfile = typeof CookhouseProfile.Type;

export const CookhouseWatchInput = Schema.Struct({
  projectId: ProjectId,
  objectiveId: Schema.optionalKey(Id),
});
export type CookhouseWatchInput = typeof CookhouseWatchInput.Type;
export const CookhouseSnapshot = Schema.Struct({
  projectId: ProjectId,
  revision: NonNegativeInt,
  profile: CookhouseProfile,
  history: Schema.Array(RunSummary),
  run: Schema.NullOr(CookhouseRun),
  providers: Schema.Array(CookhouseCandidate),
});
export type CookhouseSnapshot = typeof CookhouseSnapshot.Type;

const baseCommand = { projectId: ProjectId, requestId: Id };
const scope = { ...baseCommand, objectiveId: Id };
export const CookhouseCommand = Schema.Union([
  Schema.Struct({
    ...baseCommand,
    action: Schema.Literal("start"),
    idea: text(12_000),
    policy: Schema.optionalKey(CookhousePolicy),
    references: Schema.optionalKey(
      Schema.Array(ReferenceInput).check(Schema.isMaxLength(COOKHOUSE_REFERENCE_FILE_LIMIT)),
    ),
    allowWebWithReferences: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({ ...baseCommand, action: Schema.Literal("configure"), policy: CookhousePolicy }),
  Schema.Struct({
    ...baseCommand,
    action: Schema.Literal("remember"),
    text: text(1200),
    supersedes: Schema.optionalKey(Id),
  }),
  Schema.Struct({ ...scope, action: Schema.Literals(["pause", "resume", "cancel", "retry"]) }),
  Schema.Struct({ ...scope, action: Schema.Literal("steer"), text: text(4000) }),
  Schema.Struct({
    ...scope,
    action: Schema.Literal("assign"),
    agentId: Id,
    selection: Schema.NullOr(Model),
  }),
]);
export type CookhouseCommand = typeof CookhouseCommand.Type;
export const CookhouseReceipt = Schema.Struct({
  objectiveId: Schema.NullOr(Schema.String),
  revision: NonNegativeInt,
});
export type CookhouseReceipt = typeof CookhouseReceipt.Type;
export const CookhouseReadInput = Schema.Struct({
  projectId: ProjectId,
  objectiveId: Id,
  artifactId: Id,
});
export type CookhouseReadInput = typeof CookhouseReadInput.Type;
export const CookhouseFile = Schema.Struct({ artifact: Artifact, content: Schema.String });
export type CookhouseFile = typeof CookhouseFile.Type;
export const CookhouseExportInput = Schema.Struct({ projectId: ProjectId, objectiveId: Id });
export type CookhouseExportInput = typeof CookhouseExportInput.Type;
export const CookhouseExportResult = Schema.Struct({
  directory: Schema.String,
  branch: Schema.NullOr(Schema.String),
  files: Schema.Array(Schema.String),
});
export type CookhouseExportResult = typeof CookhouseExportResult.Type;
export class CookhouseError extends Schema.TaggedError<CookhouseError>()("CookhouseError", {
  message: Schema.String,
}) {}
