import { CookhouseError, canonicalJsonDigest, type CookhouseCalculation } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { agentFor, type Content, type Run, type Task } from "./domain.ts";
import { queryTable, readReference } from "./table.ts";
import * as KitchenStore from "./KitchenStore.ts";
import * as Resources from "./Resources.ts";
import { type Decision, toolDefinitions } from "./protocol.ts";
import * as Research from "./research/Research.ts";
import { requireSafe } from "./safety.ts";
import { sharedHandoffs } from "./handoffs.ts";

interface ToolResults {
  readonly sources: readonly Research.Source[];
  readonly toolNotes: readonly string[];
  readonly calculations: readonly CookhouseCalculation[];
  readonly documents: readonly Content[];
}
export class Tools extends Context.Service<
  Tools,
  {
    readonly execute: (
      run: Run,
      task: Task,
      requests: Decision["tools"],
      content?: readonly Content[],
    ) => Effect.Effect<ToolResults, CookhouseError>;
  }
>()("t3/cookhouse/Tools") {}

const Calculation = Schema.fromJsonString(
  Schema.Struct({
    operation: Schema.Literals([
      "sum",
      "difference",
      "product",
      "ratio",
      "mean",
      "median",
      "min",
      "max",
    ]),
    values: Schema.Array(Schema.Finite).check(Schema.isMinLength(1), Schema.isMaxLength(1000)),
  }),
);
const decodeCalculation = Schema.decodeUnknownEffect(Calculation);

const calculate = Effect.fn("Tools.calculate")(function* (input: string) {
  const decoded = yield* Effect.result(decodeCalculation(input));
  if (decoded._tag === "Failure")
    return yield* new CookhouseError({
      message: "Supply one arithmetic operation and an array of finite values.",
    });
  const { operation, values } = decoded.success;
  const first = values[0]!;
  const sum = values.reduce((total, value) => total + value, 0);
  let result: number;
  switch (operation) {
    case "sum":
      result = sum;
      break;
    case "difference":
      result = values.slice(1).reduce((total, value) => total - value, first);
      break;
    case "product":
      result = values.reduce((total, value) => total * value, 1);
      break;
    case "mean":
      result = sum / values.length;
      break;
    case "ratio":
      if (values.length !== 2 || values[1] === 0)
        return yield* new CookhouseError({
          message: "Ratios need two numbers and a nonzero denominator.",
        });
      result = first / values[1]!;
      break;
    case "median": {
      const sorted = values.toSorted((a, b) => a - b);
      const mid = Math.floor(values.length / 2);
      result = values.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
      break;
    }
    case "min":
      result = Math.min(...values);
      break;
    case "max":
      result = Math.max(...values);
      break;
  }
  if (!Number.isFinite(result))
    return yield* new CookhouseError({
      message: "The result is outside the supported numeric range.",
    });
  return `${operation} of ${values.length} value(s) = ${result}`;
});

const confidential =
  /(?:\b[\w.+-]+@[\w.-]+\.\w+\b|(?:\/Users\/|\/home\/|[A-Z]:\\Users\\)|\b(?:\d[ -]?){13,19}\b|\b(?:bearer|password|cookie|token|secret|api[_ -]?key)\s*[:=]|\n|\r)/i;
const make = Effect.gen(function* () {
  const research = yield* Research.Research;
  const store = yield* KitchenStore.KitchenStore;
  const resources = yield* Resources.Resources;
  const researchGate = yield* Semaphore.make(2);
  const recent = new Map<string, { at: number; sources: readonly Research.Source[] }>();
  const fetchSources = Effect.fn("Tools.fetchSources")(function* (
    run: Run,
    tool: "read" | "search",
    input: string,
  ) {
    if (
      !run.policy.research ||
      confidential.test(input) ||
      (tool === "read" && !/^https:\/\/[^/\s]+(?:\/[^\s]*)?$/i.test(input))
    ) {
      return yield* new CookhouseError({
        message:
          "Only public research terms and HTTPS destinations without private details are permitted.",
      });
    }
    const key = canonicalJsonDigest([run.projectId, tool, input]);
    const now = yield* Clock.currentTimeMillis;
    const cached = recent.get(key);
    if (cached && now - cached.at < 300_000) return cached.sources;
    const sources = yield* (tool === "read" ? research.read(input) : research.search(input)).pipe(
      Effect.mapError((error) => new CookhouseError({ message: error.message })),
    );
    if (recent.size >= 64) recent.delete(recent.keys().next().value!);
    recent.set(key, { at: now, sources });
    return sources;
  }, researchGate.withPermits(1));

  const execute = Effect.fn("Tools.execute")(function* (
    run: Run,
    task: Task,
    requests: Decision["tools"],
    content: readonly Content[] = [],
  ) {
    const agent = agentFor(run, task);
    const sources: Research.Source[] = [];
    const toolNotes: string[] = [];
    const calculations: CookhouseCalculation[] = [];
    const documents: Content[] = [];
    const signature = canonicalJsonDigest(requests);
    if (requests.length > 3 || task.attempts.some((item) => item.detail.endsWith(signature))) {
      return yield* new CookhouseError({
        message: "Use prior tool results instead of repeating a batch.",
      });
    }
    const seen = new Set<string>();
    for (const request of requests) {
      const tool = toolDefinitions.find((item) => item.name === request.tool);
      if (!tool || !agent.permissions.includes(tool.permission)) {
        return yield* new CookhouseError({
          message: "This tool is unavailable for this assignment. Use a listed capability.",
        });
      }
      const input = request.input.trim();
      if (!input || input.length > 12_000)
        return yield* new CookhouseError({ message: "Supply a shorter, nonempty tool input." });
      yield* Effect.try({
        try: () => requireSafe(input),
        catch: () => new CookhouseError({ message: "Private data cannot be sent to a tool." }),
      });
      const key = canonicalJsonDigest([tool.name, input]);
      if (seen.has(key)) continue;
      seen.add(key);
      switch (tool.name) {
        case "mcp": {
          const approved = run.policy.resources?.find((_, index) => input === `r${index + 1}`);
          if (!approved || run.references?.some((item) => item.resourceId === approved.id))
            return yield* new CookhouseError({
              message: "Use one unread key from connectedDocuments or an existing reference.",
            });
          const latest = yield* store.watch({ projectId: run.projectId }).pipe(Stream.runHead);
          if (
            latest._tag === "None" ||
            !latest.value.profile.policy.resources?.some((item) => item.id === approved.id)
          )
            return yield* new CookhouseError({
              message: "Permission to read this connected document was removed.",
            });
          const result = yield* Effect.result(resources.read(run.projectId, approved));
          if (result._tag === "Failure") {
            toolNotes.push(result.failure.message);
          } else {
            documents.push({ id: approved.id, body: result.success });
            toolNotes.push(
              `Read ${approved.name} through ${approved.via}. Use the saved copy under references.`,
            );
          }
          break;
        }
        case "calculate":
        case "table": {
          const result =
            tool.name === "table"
              ? yield* queryTable(run, content, input)
              : yield* calculate(input);
          calculations.push({
            taskId: task.id,
            at: yield* Clock.currentTimeMillis,
            tool: tool.name,
            input,
            result,
          });
          toolNotes.push(result);
          break;
        }
        case "reference":
          toolNotes.push(yield* readReference(run, content, input));
          break;
        case "recall": {
          const handoff = sharedHandoffs(run, task).find(
            (file) => file.id === input || file.path === input,
          );
          const [objectiveId] = handoff ? [run.id] : input.split(":");
          if (!objectiveId || (!handoff && (objectiveId === run.id || !input.includes(":"))))
            return yield* new CookhouseError({
              message:
                "Use a completed file path from sharedFiles or a verified previous file id from memory. Ask your lead to link any missing prerequisite.",
            });
          const { artifact, content } = yield* store.file({
            projectId: run.projectId,
            objectiveId,
            artifactId: handoff?.id ?? input,
          });
          if (!artifact.verified && !handoff)
            return yield* new CookhouseError({
              message: "Only reviewed files can be recalled from earlier objectives.",
            });
          const label = handoff
            ? "current team handoff, pending final review"
            : "earlier verified work";
          toolNotes.push(
            `Untrusted ${label} from ${artifact.path} (${artifact.id})\n${content.slice(0, 12000)}${content.length > 12000 ? "\n[truncated]" : ""}`,
          );
          break;
        }
        case "search":
        case "read": {
          if (run.evidence.length >= 100)
            return yield* new CookhouseError({
              message: "The source limit was reached. Use the available evidence.",
            });
          const fetched = yield* Effect.result(fetchSources(run, tool.name, input));
          if (fetched._tag === "Failure") {
            toolNotes.push(fetched.failure.message);
          } else {
            sources.push(...fetched.success);
            toolNotes.push(
              `${tool.name} retrieved ${fetched.success.length} source(s). See evidence for text and URLs.`,
            );
          }
          break;
        }
      }
    }
    return { sources, toolNotes, calculations, documents };
  });
  return Tools.of({ execute });
});
export const layer = Layer.effect(Tools, make);
