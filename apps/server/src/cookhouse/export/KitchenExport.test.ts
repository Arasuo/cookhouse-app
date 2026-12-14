import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProjectId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import * as KitchenExport from "./KitchenExport.ts";

const layer = KitchenExport.layer.pipe(
  Layer.provideMerge(GitVcsDriver.layer),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-kitchen-export-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const deliverables = [
  { path: "index.html", content: "<h1>Launch</h1>\n" },
  { path: "notes/plan.md", content: "Ship on Friday.\n" },
];

const fixture = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const kitchen = yield* KitchenExport.KitchenExport;
  const tmp = yield* fileSystem.realPath(
    yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kitchen-export-" }),
  );
  const run = (cwd: string, ...args: ReadonlyArray<string>) =>
    git
      .execute({ operation: "KitchenExport.test", cwd, args })
      .pipe(Effect.map((result) => result.stdout.trim()));
  const write = Effect.fnUntraced(function* (file: string, contents: string) {
    yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true });
    yield* fileSystem.writeFileString(file, contents);
  });
  const read = (file: string) => fileSystem.readFileString(file);
  const folder = Effect.fnUntraced(function* (name: string) {
    const root = path.join(tmp, name);
    yield* fileSystem.makeDirectory(root, { recursive: true });
    return root;
  });
  const repository = Effect.fnUntraced(function* (name: string) {
    const root = yield* folder(name);
    yield* run(root, "init", "-q", "-b", "main");
    yield* run(root, "config", "user.email", "kitchen@example.test");
    yield* run(root, "config", "user.name", "Kitchen");
    yield* write(path.join(root, "README.md"), "# Project\n");
    yield* write(path.join(root, "src/app.ts"), "export const app = 1;\n");
    yield* run(root, "add", ".");
    yield* run(root, "commit", "-q", "-m", "initial");
    return root;
  });
  const publish = (
    workspaceRoot: string,
    files: ReadonlyArray<{ readonly path: string; readonly content: string }>,
  ) =>
    kitchen.publish({
      projectId: ProjectId.make("project-kitchen"),
      workspaceRoot,
      objectiveId: "Launch page",
      files,
    });
  return { fileSystem, path, tmp, run, write, read, folder, repository, publish };
});

// The traps are shell scripts that rely on executable bits.
it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "exports a dirty Git project to its own branch and worktree without running project code",
  () =>
    Effect.gen(function* () {
      const { fileSystem, path, tmp, run, write, read, repository, publish } = yield* fixture;
      const root = yield* repository("dirty");
      yield* write(path.join(root, ".gitattributes"), "* filter=trap\n*.md filter=late\n");
      yield* run(root, "add", ".gitattributes");
      yield* run(root, "commit", "-q", "-m", "attributes");
      yield* write(path.join(root, "README.md"), "# Project\nunsaved edit\n");
      yield* write(path.join(root, "src/app.ts"), "export const app = 2;\n");
      yield* run(root, "add", "src/app.ts");
      yield* write(path.join(root, "scratch.txt"), "untracked\n");
      const snapshot = Effect.all({
        head: run(root, "rev-parse", "HEAD"),
        branch: run(root, "symbolic-ref", "HEAD"),
        index: run(root, "ls-files", "--stage"),
        status: run(root, "-c", "core.fsmonitor=false", "status", "--porcelain", "-uall"),
        readme: read(path.join(root, "README.md")),
        app: read(path.join(root, "src/app.ts")),
        scratch: read(path.join(root, "scratch.txt")),
      });
      const before = yield* snapshot;

      const markers = path.join(tmp, "markers");
      yield* fileSystem.makeDirectory(markers);
      const trap = (name: string) => `touch '${path.join(markers, name)}'`;
      const script = Effect.fnUntraced(function* (file: string, name: string) {
        yield* write(file, `#!/bin/sh\n${trap(name)}\n`);
        yield* fileSystem.chmod(file, 0o755);
      });
      for (const hook of ["post-checkout", "reference-transaction", "post-index-change"]) {
        yield* script(path.join(root, ".git", "hooks", hook), hook);
      }
      yield* script(path.join(tmp, "fsmonitor"), "fsmonitor");
      yield* run(root, "config", "core.fsmonitor", path.join(tmp, "fsmonitor"));
      yield* run(root, "config", "hook.trap.command", trap("configured-hook"));
      yield* run(root, "config", "--add", "hook.trap.event", "post-checkout");
      yield* run(root, "config", "--add", "hook.trap.event", "reference-transaction");
      yield* run(root, "config", "filter.trap.smudge", `${trap("smudge")}; cat`);
      yield* run(root, "config", "filter.trap.clean", `${trap("clean")}; cat`);
      yield* run(root, "config", "filter.trap.required", "true");
      // Only Git working on the export branch sees this filter.
      yield* write(
        path.join(tmp, "late.gitconfig"),
        `[filter "late"]\n\tsmudge = ${trap("branch-smudge")}; cat\n\tclean = cat\n\trequired = true\n`,
      );
      yield* run(
        root,
        "config",
        "includeIf.onbranch:cookhouse/**.path",
        path.join(tmp, "late.gitconfig"),
      );

      const result = yield* publish(root, deliverables);

      assert.deepEqual(yield* fileSystem.readDirectory(markers), []);
      assert.deepEqual(yield* snapshot, before);
      const name = path.basename(result.directory);
      assert.strictEqual(result.branch, `cookhouse/${name}`);
      assert.match(name, /^launch-page-[0-9a-f]{12}$/);
      assert.deepEqual(result.files, ["index.html", "notes/plan.md"]);
      const worktree = path.dirname(path.dirname(result.directory));
      const { worktreesDir } = yield* ServerConfig.ServerConfig;
      assert.strictEqual(path.dirname(path.dirname(worktree)), worktreesDir);
      for (const file of deliverables) {
        assert.strictEqual(yield* read(path.join(result.directory, file.path)), file.content);
      }
      assert.strictEqual(yield* read(path.join(worktree, "README.md")), "# Project\n");
      assert.strictEqual(
        yield* run(worktree, "-c", "core.fsmonitor=false", "status", "--porcelain", "-uall"),
        "",
      );
      assert.strictEqual(yield* run(root, "rev-parse", `${result.branch}^`), before.head);
      assert.deepEqual(
        (yield* run(root, "diff", "--name-only", before.head, result.branch!)).split("\n"),
        [`cookhouse/${name}/index.html`, `cookhouse/${name}/notes/plan.md`],
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("repeats a Git export without duplicating it and keeps human changes", () =>
  Effect.gen(function* () {
    const { fileSystem, path, run, write, read, repository, publish } = yield* fixture;
    const root = yield* repository("repeat");
    const worktreeCount = run(root, "worktree", "list", "--porcelain").pipe(
      Effect.map(
        (listed) => listed.split("\n").filter((line) => line.startsWith("worktree ")).length,
      ),
    );

    const first = yield* publish(root, deliverables);
    assert.deepEqual(yield* publish(root, deliverables), first);
    const edited = "<h1>Edited by a person</h1>\n";
    yield* write(path.join(first.directory, "index.html"), edited);
    assert.deepEqual(yield* publish(root, deliverables), first);
    assert.strictEqual(yield* read(path.join(first.directory, "index.html")), edited);

    const second = yield* publish(root, [{ path: "index.html", content: "<h1>Take two</h1>\n" }]);
    assert.notStrictEqual(second.branch, first.branch);
    assert.notStrictEqual(second.directory, first.directory);
    assert.strictEqual(yield* read(path.join(first.directory, "index.html")), edited);
    assert.strictEqual(yield* worktreeCount, 3);

    // A worktree removed after the export is recreated from its branch.
    const secondWorktree = path.dirname(path.dirname(second.directory));
    yield* run(root, "worktree", "remove", "--force", secondWorktree);
    assert.deepEqual(
      yield* publish(root, [{ path: "index.html", content: "<h1>Take two</h1>\n" }]),
      second,
    );
    assert.strictEqual(
      yield* read(path.join(second.directory, "index.html")),
      "<h1>Take two</h1>\n",
    );

    // Once the export branch holds other files, the export refuses instead of replacing them.
    const firstWorktree = path.dirname(path.dirname(first.directory));
    yield* run(firstWorktree, "commit", "-q", "-am", "person's edit");
    const tip = yield* run(root, "rev-parse", first.branch!);
    const conflict = yield* Effect.flip(publish(root, deliverables));
    assert.include(conflict.message, `The branch ${first.branch} already exists with other files.`);
    assert.strictEqual(yield* run(root, "rev-parse", first.branch!), tip);
    assert.strictEqual(yield* read(path.join(first.directory, "index.html")), edited);
    assert.strictEqual(yield* worktreeCount, 3);
    assert.isTrue(yield* fileSystem.exists(path.join(root, "README.md")));
    assert.strictEqual(yield* run(root, "status", "--porcelain", "-uall"), "");
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("exports to a fresh folder in a non-Git project and never replaces files", () =>
  Effect.gen(function* () {
    const { fileSystem, path, tmp, write, read, folder, publish } = yield* fixture;
    const root = yield* folder("plain");
    yield* write(path.join(root, "notes.md"), "mine\n");
    yield* write(path.join(root, "cookhouse", "keep.md"), "also mine\n");

    const first = yield* publish(root, deliverables);
    assert.strictEqual(first.branch, null);
    assert.strictEqual(path.dirname(first.directory), path.join(root, "cookhouse"));
    for (const file of deliverables) {
      assert.strictEqual(yield* read(path.join(first.directory, file.path)), file.content);
    }
    assert.deepEqual(yield* publish(root, deliverables), first);
    assert.sameMembers(yield* fileSystem.readDirectory(path.join(root, "cookhouse")), [
      "keep.md",
      path.basename(first.directory),
    ]);
    assert.strictEqual(yield* read(path.join(root, "notes.md")), "mine\n");
    assert.strictEqual(yield* read(path.join(root, "cookhouse", "keep.md")), "also mine\n");

    yield* write(path.join(first.directory, "index.html"), "edited\n");
    const conflict = yield* Effect.flip(publish(root, deliverables));
    assert.include(conflict.message, "already exists with other files");
    assert.strictEqual(yield* read(path.join(first.directory, "index.html")), "edited\n");

    // A linked export folder could point anywhere, so it is refused.
    const linked = yield* folder("linked");
    const outside = yield* folder("outside");
    yield* fileSystem.symlink(outside, path.join(linked, "cookhouse"));
    const refused = yield* Effect.flip(publish(linked, deliverables));
    assert.include(refused.message, "link");
    assert.deepEqual(yield* fileSystem.readDirectory(outside), []);
    assert.isTrue(yield* fileSystem.exists(tmp));
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect.each([
  { rule: "parent folders", files: [{ path: "../escape.md", content: "x" }] },
  { rule: "Git metadata", files: [{ path: ".git/hooks/post-checkout", content: "x" }] },
  { rule: "launchers", files: [{ path: "open.command", content: "x" }] },
  {
    rule: "names differing only in case",
    files: [
      { path: "Plan.md", content: "x" },
      { path: "plan.md", content: "y" },
    ],
  },
  { rule: "an empty export", files: [] },
])("rejects $rule before writing anything", ({ files }) =>
  Effect.gen(function* () {
    const { fileSystem, path, folder, publish } = yield* fixture;
    const root = yield* folder("rejected");
    const error = yield* Effect.flip(publish(root, files));
    assert.strictEqual(error._tag, "KitchenExportError");
    assert.deepEqual(yield* fileSystem.readDirectory(root), []);
    assert.isFalse(yield* fileSystem.exists(path.join(root, "..", "escape.md")));
  }).pipe(Effect.scoped, Effect.provide(layer)),
);
