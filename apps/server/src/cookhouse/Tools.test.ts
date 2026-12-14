import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import { DEFAULT_COOKHOUSE_POLICY, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Option from "effect/Option";
import migration from "../persistence/Migrations/137_Cookhouse.ts";
import * as KitchenStore from "./KitchenStore.ts";
import * as Resources from "./Resources.ts";
import * as Tools from "./Tools.ts";
import { applyCommand, emptyBoard } from "./domain.ts";
import { recruit } from "./delegation.ts";
import { claimReady } from "./scheduler.ts";
import { settle } from "./settlement.ts";
import { type Assignment, contextFor } from "./protocol.ts";
import * as Research from "./research/Research.ts";

const projectId = ProjectId.make("demo");
const start = () => {
  const board = emptyBoard(projectId);
  applyCommand(
    board,
    { action: "start", projectId, idea: "Design a small pilot.", requestId: "req" },
    1,
    "live",
  );
  return { run: board.run!, profile: board.profile };
};
const assignment = (role: string, lead = false): Assignment => ({
  key: role,
  role,
  goal: "Run " + role,
  skill: "Writing",
  priority: 1,
  criteria: ["Clear"],
  outputs: ["Document"],
  canDelegate: lead,
  needsResearch: false,
  replaces: "",
  dependsOn: [],
});

const noResearch = Layer.succeed(
  Research.Research,
  Research.Research.of({
    read: () => Effect.die("No web request permitted"),
    search: () => Effect.die("No web request permitted"),
  }),
);
const local = Tools.layer.pipe(
  Layer.provide(
    Layer.succeed(
      Resources.Resources,
      Resources.Resources.of({
        catalog: () => Effect.die("No discovery permitted"),
        read: (_project, item) =>
          item.id === "first" ? Effect.succeed("city,total\nWest,23") : Effect.die("No access"),
      }),
    ),
  ),
  Layer.provide(noResearch),
  Layer.provideMerge(KitchenStore.layer),
  Layer.provide(Layer.effectDiscard(migration)),
  Layer.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
  Layer.provide(NodeCrypto.layer),
);

it.effect(
  "limits arithmetic to numeric operations, rejects overflow, and deduplicates inputs",
  () =>
    Effect.gen(function* () {
      const tools = yield* Tools.Tools;
      const { run } = start();
      const calculate = (input: string) => ({ tool: "calculate", input });
      const valid = calculate('{"operation":"median","values":[15,3,8,1]}');
      const result = yield* tools.execute(run, run.tasks[0]!, [valid, valid]);
      expect(result.toolNotes).toEqual(["median of 4 value(s) = 5.5"]);
      for (const input of [
        '{"operation":"ratio","values":[8,0]}',
        '{"operation":"product","values":[1e305,1e305]}',
        '{"operation":"eval","values":[0]}',
      ]) {
        yield* Effect.flip(tools.execute(run, run.tasks[0]!, [calculate(input)]));
      }
      yield* Effect.flip(tools.execute(run, run.tasks[0]!, [valid, valid, valid, valid]));
    }).pipe(Effect.provide(local)),
);

it.effect("rejects ungranted capabilities and withholds private details from research tools", () =>
  Effect.gen(function* () {
    const tools = yield* Tools.Tools;
    const { run } = start();
    const parent = run.tasks[0]!;
    recruit(run, parent, [assignment("Editor")], 2);
    for (const request of [
      { tool: "read", input: "http://example.org/" },
      { tool: "search", input: "person@example.org" },
      { tool: "read", input: "https://example.org/?password=private" },
    ]) {
      const result = yield* Effect.result(tools.execute(run, parent, [request]));
      if (result._tag === "Success") {
        expect(result.success.sources).toEqual([]);
        expect(result.success.toolNotes[0]).toMatch(/private/);
      }
    }
    for (const tool of ["shell", "search", "read"]) {
      const issue = yield* Effect.flip(
        tools.execute(run, run.tasks[1]!, [{ tool, input: "example" }]),
      );
      expect(issue.message).toMatch(/unavailable/);
    }
  }).pipe(Effect.provide(local)),
);

it.effect(
  "shares finished peer files by name within the department and keeps unrelated drafts private",
  () =>
    Effect.gen(function* () {
      const { run, profile } = start();
      const store = yield* KitchenStore.KitchenStore;
      run.id = (yield* store.command({
        projectId,
        action: "start",
        requestId: "req",
        idea: run.idea,
      })).objectiveId!;
      recruit(run, run.tasks[0]!, [assignment("Desk", true), assignment("Promotion")], 2);
      recruit(run, run.tasks[1]!, [assignment("Writer"), assignment("Reviewer")], 3);
      const writer = run.tasks[3]!;
      const reviewer = run.tasks[4]!;
      const artifact = {
        author: writer.owner,
        taskId: writer.id,
        path: "desk.md",
        version: 1,
        id: `${run.id}:f1`,
        digest: "a".repeat(64),
        bytes: 12,
        checks: ["checked"],
        createdAt: 4,
        verified: false,
      };
      run.artifacts.push(artifact);
      yield* store.update(projectId, run.id, (stored) => {
        Object.assign(stored, run);
        return { value: true, writes: [{ id: artifact.id, body: "Count at entry." }] };
      });
      const tools = yield* Tools.Tools;
      const read = [{ tool: "recall", input: "desk.md" }];
      yield* Effect.flip(tools.execute(run, reviewer, read));
      writer.status = "completed";
      yield* Effect.flip(tools.execute(run, run.tasks[2]!, read));
      expect(contextFor(profile, run, reviewer, []).sharedFiles.map((file) => file.path)).toEqual([
        "desk.md",
      ]);
      const result = yield* tools.execute(run, reviewer, read);
      expect(result.toolNotes[0]).toContain("Count at entry.");
      expect(result.toolNotes[0]).toContain("pending final review");
      reviewer.goal = "Proofread desk.md";
      expect(
        contextFor(profile, run, reviewer, [{ id: artifact.id, body: "Count at entry." }]).files[0]
          ?.body,
      ).toBe("Count at entry.");
      const unverified = yield* Effect.flip(
        tools.execute({ ...run, id: "later", artifacts: [] }, reviewer, [
          { tool: "recall", input: artifact.id },
        ]),
      );
      expect(unverified.message).toContain("Only reviewed files");
    }).pipe(Effect.provide(local)),
);
it.effect(
  "uses all rows of an attached file, scopes its tools and records reproducible calculations",
  () =>
    Effect.gen(function* () {
      const tools = yield* Tools.Tools;
      const board = emptyBoard(projectId);
      const content = applyCommand(
        board,
        {
          action: "start",
          projectId,
          requestId: "q",
          idea: "Find average attendance by venue",
          references: [
            {
              name: "attendance.csv",
              content:
                'venue,visits,day\n"Park, west",5,Sat\n"Park, west",9,Sat\n"Park, west",,Sat\nLibrary,3,Sat\nLibrary,8,Sun\n',
            },
            {
              name: "teams.json",
              content: '[{"team":"A","seats":2},{"team":"B","seats":4},{"team":"A","seats":6}]',
            },
            { name: "notes.txt", content: "Do not publish. ".repeat(900) + "END" },
          ],
        },
        1,
        "job",
      )!;
      const run = board.run!;
      const task = run.tasks[0]!;
      expect(run.policy.research).toBe(false);
      expect(board.profile.policy.research).toBe(true);
      expect(contextFor(board.profile, run, task, content).references?.[2]?.truncated).toBe(true);
      expect(contextFor(board.profile, run, task, content).tools.map((t) => t.name)).not.toContain(
        "read",
      );
      const requests = [
        {
          tool: "table",
          input:
            '{"file":"attendance.csv","column":"visits","groupBy":"venue","filter":{"column":"day","equals":"Sat"}}',
        },
        { tool: "table", input: '{"file":"teams.json","groupBy":"team"}' },
        { tool: "reference", input: '{"file":"notes.txt","offset":14390}' },
      ];
      const result = yield* tools.execute(run, task, requests, content);
      expect(result.calculations.map((item) => item.input)).toEqual(
        requests.slice(0, 2).map((item) => item.input),
      );
      expect(result.toolNotes[0]).toBe(
        '{"source":"attendance.csv","rowCount":5,"matched":4,"groups":[{"label":"Library","rows":1,"numbers":1,"sum":3,"mean":3,"min":3,"max":3},{"label":"Park, west","rows":3,"numbers":2,"sum":14,"mean":7,"min":5,"max":9}]}',
      );
      expect(result.toolNotes[1]).toContain('{"label":"A","rows":2},{"label":"B","rows":1}');
      expect(result.toolNotes[2]).toContain("END");
      expect(result.calculations).toHaveLength(2);
      for (const input of [
        '{"file":"../missing.csv"}',
        '{"file":"teams.json","column":"missing"}',
        '{"file":"attendance.csv","column":"day"}',
        '{"file":"teams.json","sql":"SELECT 1"}',
      ]) {
        yield* Effect.flip(tools.execute(run, task, [{ tool: "table", input }], content));
      }
      yield* Effect.flip(tools.execute(run, task, [requests[0]!], []));
      run.agents[0]!.permissions = ["message"];
      yield* Effect.flip(tools.execute(run, task, [requests[0]!], content));
      expect(contextFor(board.profile, run, task, content).references).toBeUndefined();
    }).pipe(Effect.provide(local)),
);

it.effect("rejects malformed and truncated data instead of calculating from a preview", () =>
  Effect.gen(function* () {
    const tools = yield* Tools.Tools;
    const { run } = start();
    run.references = [{ id: "in", name: "data.tsv", bytes: 5 }];
    const request = [{ tool: "table", input: '{"file":"data.tsv","column":"b"}' }];
    for (const body of [
      "a\tb\n1",
      "a\tb\n1\t2\n3\t4\t5",
      "a\ta\n1\t2",
      "a\tb\n1\t1e309",
      "a\tb\n" + "1\t1\n".repeat(5001),
    ]) {
      yield* Effect.flip(tools.execute(run, run.tasks[0]!, request, [{ id: "in", body }]));
    }
    const result = yield* tools.execute(run, run.tasks[0]!, request, [
      { id: "in", body: "a\tb\n" + "1\t2\n".repeat(2500) },
    ]);
    expect(result.toolNotes[0]).toContain('"sum":5000');
  }).pipe(Effect.provide(local)),
);
it.effect(
  "materializes the authorized version privately and rechecks access even during an active run",
  () =>
    Effect.gen(function* () {
      const tools = yield* Tools.Tools;
      const store = yield* KitchenStore.KitchenStore;
      const resource = { id: "first", server: "server", via: "library", name: "visitors.csv" };
      const policy = { ...DEFAULT_COOKHOUSE_POLICY, resources: [resource] };
      const command = {
        action: "start",
        projectId,
        requestId: "start",
        idea: "Check attendance.",
        policy,
      } as const;
      const blank = emptyBoard(projectId);
      applyCommand(blank, command, 0, "blank");
      expect(blank.run?.policy.resources).toEqual([]);
      yield* store.command({ action: "configure", projectId, requestId: "give", policy });
      const objectiveId = (yield* store.command(command)).objectiveId!;
      const claim = yield* store.update(projectId, objectiveId, (run, profile, at) => ({
        value: claimReady(
          run,
          profile,
          [
            {
              provider: "demo",
              instanceId: ProviderInstanceId.make("demo"),
              label: "Model",
              model: "sample",
              available: true,
              rank: 1,
              isDefault: true,
              contextWindow: null,
              reason: null,
            },
          ],
          at,
          1,
        )[0]!,
      }));
      const current = store
        .watch({ projectId })
        .pipe(Stream.runHead, Effect.map(Option.getOrThrow));
      const snapshot = yield* current;
      const run = snapshot.run!;
      const task = run.tasks[0]!;
      expect(run.policy.research).toBe(false);
      const ctx = contextFor(snapshot.profile, run, task, []);
      expect(ctx.connectedDocuments).toEqual([{ key: "r1", name: "visitors.csv", via: "library" }]);
      expect(ctx.tools.map((tool) => tool.name)).not.toContain("search");
      const requests = [{ tool: "mcp", input: "r1" }];
      yield* Effect.flip(tools.execute(run, task, [{ tool: "mcp", input: "docs://other" }]));
      const result = yield* tools.execute(run, task, requests);
      const outcome = {
        ...result,
        files: [],
        decision: {
          action: "tools",
          strategy: "independent",
          rationale: "Use the authorized data.",
          summary: "Read the table.",
          criteria: ["Correct total"],
          assignments: [],
          tools: requests,
          files: [],
          checks: [],
          notes: [],
          messages: [],
        },
      } as const;
      yield* store.update(projectId, objectiveId, (live, profile, at) => ({
        value: true,
        writes: settle(profile, live, claim!, outcome, at),
      }));
      const board = yield* current;
      expect(board.run?.references).toMatchObject([
        { name: "visitors.csv", resourceId: "first", via: "library" },
      ]);
      const content = yield* store.contents(projectId, objectiveId);
      expect(content.map((item) => item.body)).toEqual(["city,total\nWest,23"]);
      const loaded = board.run!;
      const next = contextFor(board.profile, loaded, loaded.tasks[0]!, content);
      expect(next.connectedDocuments).toEqual([]);
      expect(next.tools.map((tool) => tool.name)).not.toContain("mcp");
      expect(next.references?.[0]?.excerpt).toContain("West,23");
      const data = yield* tools.execute(
        loaded,
        loaded.tasks[0]!,
        [{ tool: "table", input: '{"file":"visitors.csv","column":"total"}' }],
        content,
      );
      expect(data.toolNotes[0]).toContain('"sum":23');
      yield* store.command({
        action: "configure",
        projectId,
        requestId: "withdraw",
        policy: DEFAULT_COOKHOUSE_POLICY,
      });
      expect((yield* Effect.flip(tools.execute(run, task, requests))).message).toContain("removed");
      run.agents[0]!.permissions = ["message"];
      expect(contextFor(board.profile, run, task, []).connectedDocuments).toBeUndefined();
      yield* Effect.flip(tools.execute(run, task, requests));
    }).pipe(Effect.provide(local)),
);
