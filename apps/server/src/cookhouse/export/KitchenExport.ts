import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import type { GitCommandError, ProjectId } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as KeyedLock from "@t3tools/shared/KeyedLock";

import * as ServerConfig from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as GitVcsDriver from "../../vcs/GitVcsDriver.ts";
import { gitConfigEnv, WORKSPACE_GIT_HARDENED_CONFIG_ARGS } from "../../vcs/VcsProcess.ts";
import { resolveWorktreesDirectory } from "../../worktreesDirectory.ts";

/** `message` is written for the person who asked for the export and never holds file contents. */
export class KitchenExportError extends Schema.TaggedError<KitchenExportError>()(
  "KitchenExportError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export class KitchenExport extends Context.Service<
  KitchenExport,
  {
    /**
     * Writes verified deliverables to `cookhouse/<name>/`: on a new branch and worktree for a Git
     * project, or in a new folder inside any other project. Never changes existing files, the
     * project's checkout or its index, and runs no hooks, filters or project commands.
     */
    readonly publish: (input: {
      readonly projectId: ProjectId;
      readonly workspaceRoot: string;
      readonly objectiveId: string;
      readonly files: ReadonlyArray<{ readonly path: string; readonly content: string }>;
    }) => Effect.Effect<
      {
        readonly directory: string;
        readonly branch: string | null;
        readonly files: ReadonlyArray<string>;
      },
      KitchenExportError
    >;
  }
>()("t3/cookhouse/export/KitchenExport") {}

const EXPORT_FOLDER = "cookhouse";
const MAX_FILES = 200;
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_PATH_LENGTH = 240;
const MAX_DEPTH = 12;
// Mirrors the kitchen's own artifact paths: no hidden names, `..`, separators or drive letters.
const SAFE_SEGMENT = /^[\p{L}\p{N}_-][\p{L}\p{N}_. ()-]{0,99}$/u;
const WINDOWS_DEVICE = /^(?:aux|con|prn|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
const LAUNCHER =
  /\.(?:lnk|url|desktop|command|exe|app|bat|cmd|ps1|scf|reg|vbs|mobileconfig|pem|key|p12)$/i;

// Applied to every command: no fsmonitor daemon, no submodule recursion and no transport,
// so neither repository configuration nor a partial clone's lazy fetch reaches the network.
const HARDENED_ARGS = [
  ...WORKSPACE_GIT_HARDENED_CONFIG_ARGS,
  "-c",
  "submodule.recurse=false",
  "-c",
  "protocol.allow=never",
];
const OFFLINE_ENV = { GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" };
const EXPORT_IDENTITY = {
  GIT_AUTHOR_NAME: "Cookhouse",
  GIT_AUTHOR_EMAIL: "cookhouse@export.invalid",
  GIT_COMMITTER_NAME: "Cookhouse",
  GIT_COMMITTER_EMAIL: "cookhouse@export.invalid",
};

const NOTHING_CHANGED = "Nothing in your project was changed.";

interface ExportFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

interface Repository {
  readonly toplevel: string;
  /** The project folder inside the repository, `""` or ending in `/`. */
  readonly prefix: string;
  /** Null before the first commit. */
  readonly base: string | null;
}

interface TreeEntry {
  readonly mode: string;
  readonly type: string;
  readonly oid: string;
  readonly name: string;
}

const isKitchenExportError = Schema.is(KitchenExportError);
const invalid = (message: string) => Effect.fail(new KitchenExportError({ message }));

const validateFiles = Effect.fn("KitchenExport.validateFiles")(function* (
  files: ReadonlyArray<{ readonly path: string; readonly content: string }>,
) {
  if (files.length === 0) return yield* invalid("Choose at least one file to export.");
  if (files.length > MAX_FILES) {
    return yield* invalid(`Exports are limited to ${MAX_FILES} files.`);
  }
  const encoder = new TextEncoder();
  // Case-folded so the export lands the same way on case-insensitive disks.
  const claimed = new Map<string, { exact: string; folder: boolean; number: number }>();
  const validated: Array<ExportFile> = [];
  let bytes = 0;
  for (const [index, file] of files.entries()) {
    const number = index + 1;
    const path = file.path.normalize("NFC");
    const segments = path.split("/");
    if (path.length === 0 || path.length > MAX_PATH_LENGTH || segments.length > MAX_DEPTH) {
      return yield* invalid(`File ${number} needs a relative path of up to 240 characters.`);
    }
    if (
      !segments.every(
        (segment) =>
          SAFE_SEGMENT.test(segment) && !/[. ]$/.test(segment) && !WINDOWS_DEVICE.test(segment),
      )
    ) {
      return yield* invalid(
        `File ${number} has an unsafe path. Use relative folders and names made of letters, numbers, spaces, dots, dashes, underscores and parentheses, without hidden names or "..".`,
      );
    }
    if (segments.some((segment) => LAUNCHER.test(segment))) {
      return yield* invalid(
        `File ${number} is a type that can run or hold keys, so it isn't exported.`,
      );
    }
    for (let depth = 1; depth <= segments.length; depth++) {
      const exact = segments.slice(0, depth).join("/");
      const folder = depth < segments.length;
      const earlier = claimed.get(exact.toLowerCase());
      if (earlier === undefined) {
        claimed.set(exact.toLowerCase(), { exact, folder, number });
      } else if (!earlier.folder || !folder || earlier.exact !== exact) {
        return yield* invalid(
          `Files ${earlier.number} and ${number} would land on the same path. Names can't differ only in letter case, and a file can't share a folder's name.`,
        );
      }
    }
    const encoded = encoder.encode(file.content);
    bytes += encoded.byteLength;
    if (bytes > MAX_BYTES) {
      return yield* invalid(`Exports are limited to ${MAX_BYTES / 1024 / 1024} MB.`);
    }
    validated.push({ path, bytes: encoded });
  }
  return validated.sort((left, right) => (left.path < right.path ? -1 : 1));
});

const slugOf = (objectiveId: string) =>
  objectiveId
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 24)
    .replace(/-+$/, "") || "objective";

const sameBytes = (left: Uint8Array, right: Uint8Array) =>
  left.byteLength === right.byteLength && left.every((byte, index) => byte === right[index]);

const parseTree = (stdout: string): Array<TreeEntry> =>
  stdout
    .split("\0")
    .filter((record) => record !== "")
    .map((record) => {
      const tab = record.indexOf("\t");
      const [mode = "", type = "", oid = ""] = record.slice(0, tab).split(" ");
      return { mode, type, oid, name: record.slice(tab + 1) };
    });

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const locks = yield* KeyedLock.make<string>();

  const runGit = (
    operation: string,
    cwd: string,
    args: ReadonlyArray<string>,
    options: {
      readonly stdin?: string;
      readonly env?: NodeJS.ProcessEnv;
      readonly timeoutMs?: number | null;
      readonly allowNonZeroExit?: boolean;
    } = {},
  ) =>
    git
      .execute({
        operation: `KitchenExport.${operation}`,
        cwd,
        args: [...HARDENED_ARGS, ...args],
        env: { ...OFFLINE_ENV, ...options.env },
        ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
        ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
        ...(options.allowNonZeroExit ? { allowNonZeroExit: true } : {}),
      })
      .pipe(Effect.provideService(GitVcsDriver.RepositoryHooks, { _tag: "none" }));

  // Wraps one stage's Git and disk failures; KitchenExportErrors raised inside pass through.
  const failingWith =
    (message: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.mapError((cause) =>
          isKitchenExportError(cause) ? cause : new KitchenExportError({ message, cause }),
        ),
      );

  const resolveRoot = Effect.fn("KitchenExport.resolveRoot")(function* (workspaceRoot: string) {
    if (!path.isAbsolute(workspaceRoot)) {
      return yield* invalid("The project folder must be an absolute path.");
    }
    const root = yield* fileSystem.realPath(workspaceRoot);
    if ((yield* fileSystem.stat(root)).type !== "Directory") {
      return yield* invalid("The project folder isn't a folder.");
    }
    return root;
  }, failingWith("The project folder can't be found."));

  const detectRepository = Effect.fn("KitchenExport.detectRepository")(
    function* (root: string) {
      const probe = yield* runGit("detectRepository", root, [
        "rev-parse",
        "--show-toplevel",
        "--show-prefix",
      ]).pipe(
        Effect.map((result) => result.stdout),
        Effect.catchTags({
          GitCommandError: (error) =>
            error.reason === "not_a_repository" ? Effect.succeed(null) : Effect.fail(error),
        }),
      );
      if (probe === null) return null;
      const [toplevel = "", prefix = ""] = probe.split("\n");
      const head = yield* runGit(
        "readHead",
        root,
        ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
        { allowNonZeroExit: true },
      );
      if (head.exitCode !== 0 && head.exitCode !== 1) {
        return yield* invalid(
          `Git couldn't read this project's current commit. ${NOTHING_CHANGED}`,
        );
      }
      const base = head.exitCode === 0 ? head.stdout.trim() : null;
      if (prefix !== "" && base !== null) {
        // A folder the repository doesn't track only sits inside it; its files aren't in Git.
        const tracked = yield* runGit(
          "checkTracked",
          root,
          ["rev-parse", "--verify", "--quiet", "HEAD:./"],
          { allowNonZeroExit: true },
        );
        if (tracked.exitCode !== 0) return null;
      }
      return { toplevel, prefix, base } satisfies Repository;
    },
    failingWith(`Git couldn't read this project's repository. ${NOTHING_CHANGED}`),
  );

  const exportName = Effect.fn("KitchenExport.exportName")(function* (
    projectId: ProjectId,
    objectiveId: string,
    files: ReadonlyArray<ExportFile>,
  ) {
    // Length-prefixed, so no two inputs share an encoding.
    const header = new TextEncoder().encode(
      [projectId, objectiveId, ...files.flatMap((file) => [file.path, String(file.bytes.length)])]
        .map((part) => `${part.length}:${part}`)
        .join(""),
    );
    const contents = new Uint8Array(
      header.length + files.reduce((total, file) => total + file.bytes.length, 0),
    );
    contents.set(header);
    let offset = header.length;
    for (const file of files) {
      contents.set(file.bytes, offset);
      offset += file.bytes.length;
    }
    const hash = yield* digest.digestHex(Digest.sha256, contents);
    return `${slugOf(objectiveId)}-${hash.slice(0, 12)}`;
  });

  const makeTree = (cwd: string, entries: ReadonlyArray<TreeEntry>) =>
    runGit("writeTree", cwd, ["mktree", "-z", "--missing"], {
      stdin: entries
        .map((entry) => `${entry.mode} ${entry.type} ${entry.oid}\t${entry.name}\0`)
        .join(""),
    }).pipe(Effect.map((result) => result.stdout.trim()));

  const readTree = (cwd: string, treeish: string) =>
    runGit("readTree", cwd, ["ls-tree", "-z", "--full-tree", treeish]).pipe(
      Effect.map((result) => parseTree(result.stdout)),
    );

  // Plumbing only: objects are hashed raw, so no clean filter or attribute applies.
  const writeExportTree = Effect.fn("KitchenExport.writeExportTree")(function* (
    cwd: string,
    files: ReadonlyArray<ExportFile>,
  ) {
    const staging = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-kitchen-export-" });
    const staged = yield* Effect.forEach(
      files,
      (file, index) => {
        const stagedPath = path.join(staging, String(index));
        return fileSystem.writeFile(stagedPath, file.bytes).pipe(Effect.as(stagedPath));
      },
      { concurrency: 8 },
    );
    const hashed = yield* runGit(
      "writeBlobs",
      cwd,
      ["hash-object", "-w", "--no-filters", "--stdin-paths"],
      { stdin: `${staged.join("\n")}\n` },
    );
    const blobs = hashed.stdout.split("\n").filter((line) => line !== "");
    if (blobs.length !== files.length) {
      return yield* invalid(`Git couldn't store the files. ${NOTHING_CHANGED}`);
    }

    interface Folder {
      readonly files: Array<TreeEntry>;
      readonly folders: Map<string, Folder>;
    }
    const root: Folder = { files: [], folders: new Map() };
    for (const [index, file] of files.entries()) {
      const segments = file.path.split("/");
      let folder = root;
      for (const segment of segments.slice(0, -1)) {
        let child = folder.folders.get(segment);
        if (child === undefined) {
          child = { files: [], folders: new Map() };
          folder.folders.set(segment, child);
        }
        folder = child;
      }
      folder.files.push({
        mode: "100644",
        type: "blob",
        oid: blobs[index]!,
        name: segments.at(-1)!,
      });
    }
    const writeFolder = (folder: Folder): Effect.Effect<string, GitCommandError> =>
      Effect.forEach(folder.folders, ([name, child]) =>
        writeFolder(child).pipe(
          Effect.map((oid): TreeEntry => ({ mode: "040000", type: "tree", oid, name })),
        ),
      ).pipe(Effect.flatMap((trees) => makeTree(cwd, [...folder.files, ...trees])));
    return yield* writeFolder(root);
  });

  /** Adds `subtree` at `segments` under `treeish`, refusing to replace anything already there. */
  const graft: (
    cwd: string,
    treeish: string | null,
    segments: ReadonlyArray<string>,
    subtree: string,
    walked: string,
  ) => Effect.Effect<string, KitchenExportError | GitCommandError> = Effect.fn(
    "KitchenExport.graft",
  )(function* (cwd, treeish, segments, subtree, walked) {
    const [name = "", ...rest] = segments;
    const here = walked === "" ? name : `${walked}/${name}`;
    const entries = treeish === null ? [] : yield* readTree(cwd, treeish);
    const existing = entries.find((entry) => entry.name === name);
    const lookalike = entries.some(
      (entry) => entry.name !== name && entry.name.toLowerCase() === name.toLowerCase(),
    );
    if (
      rest.length === 0 ? existing !== undefined || lookalike : existing === undefined && lookalike
    ) {
      return yield* invalid(`The project already has ${here}. ${NOTHING_CHANGED}`);
    }
    if (rest.length > 0 && existing !== undefined && existing.type !== "tree") {
      return yield* invalid(
        `The project has a file at ${here} where the export folder goes. ${NOTHING_CHANGED}`,
      );
    }
    const oid =
      rest.length === 0 ? subtree : yield* graft(cwd, existing?.oid ?? null, rest, subtree, here);
    return yield* makeTree(cwd, [
      ...entries.filter((entry) => entry.name !== name),
      { mode: "040000", type: "tree", oid, name },
    ]);
  });

  const readObject = (cwd: string, revision: string) =>
    runGit("readObject", cwd, ["rev-parse", "--verify", "--quiet", revision], {
      allowNonZeroExit: true,
    }).pipe(Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : null)));

  const listWorktrees = Effect.fn("KitchenExport.listWorktrees")(function* (cwd: string) {
    const listed = yield* runGit("listWorktrees", cwd, ["worktree", "list", "--porcelain", "-z"], {
      allowNonZeroExit: true,
    });
    // Git before 2.36 has no -z.
    const records =
      listed.exitCode === 0
        ? listed.stdout
        : (yield* runGit("listWorktrees", cwd, [
            "worktree",
            "list",
            "--porcelain",
          ])).stdout.replaceAll("\n", "\0");
    const worktrees: Array<{ path: string; branch: string | null; prunable: boolean }> = [];
    for (const record of records.split("\0\0")) {
      const fields = record.split("\0");
      const worktree = fields.find((field) => field.startsWith("worktree "));
      if (worktree === undefined) continue;
      worktrees.push({
        path: worktree.slice("worktree ".length),
        branch:
          fields.find((field) => field.startsWith("branch "))?.slice("branch ".length) ?? null,
        prunable: fields.some((field) => field === "prunable" || field.startsWith("prunable ")),
      });
    }
    return worktrees;
  });

  /**
   * Every filter driver set where the checkout runs, disabled through the environment, which
   * carries any driver name intact. Read inside the new worktree so `includeIf "onbranch:"`
   * configuration for the export branch is included.
   */
  const disableFilters = Effect.fn("KitchenExport.disableFilters")(function* (cwd: string) {
    const listed = yield* runGit(
      "listFilters",
      cwd,
      ["config", "-z", "--name-only", "--get-regexp", "^filter\\."],
      // `git config` alone reads only the file GIT_CONFIG names.
      { allowNonZeroExit: true, env: { GIT_CONFIG: undefined } },
    );
    if (listed.exitCode === 1 && listed.stdout === "") return {};
    if (listed.exitCode !== 0 || listed.stdoutTruncated) {
      return yield* invalid(`Git couldn't read the project's filter settings. ${NOTHING_CHANGED}`);
    }
    const drivers = new Set(
      listed.stdout
        .split("\0")
        .map((key) => key.slice("filter.".length, key.lastIndexOf(".")))
        .filter((name) => name !== ""),
    );
    const hostEnv = yield* HostProcess.Environment;
    const platform = yield* HostProcess.Platform;
    const env: NodeJS.ProcessEnv = {};
    for (const driver of drivers) {
      for (const [key, value] of [
        ["clean", ""],
        ["smudge", ""],
        ["process", ""],
        ["required", "false"],
      ] as const) {
        const added = gitConfigEnv(
          { ...hostEnv, ...env },
          `filter.${driver}.${key}`,
          value,
          platform,
        );
        if (Object.keys(added).length === 0) {
          return yield* invalid(`Git's environment settings are invalid. ${NOTHING_CHANGED}`);
        }
        Object.assign(env, added);
      }
    }
    return env;
  });

  /**
   * `worktree add` alone would run the checkout with the project's hooks and filters, so the
   * worktree is added empty and filled by a reset with both disabled. Uninterruptible so a
   * cancelled request can't leave a half-filled worktree that a retry would take as complete.
   */
  const addWorktree = Effect.fn("KitchenExport.addWorktree")(function* (
    cwd: string,
    location: string,
    branch: string,
  ) {
    yield* runGit("addWorktree", cwd, ["worktree", "add", "--no-checkout", "--", location, branch]);
    yield* Effect.gen(function* () {
      const env = yield* disableFilters(location);
      yield* runGit(
        "checkout",
        location,
        ["reset", "--hard", "--quiet", "--no-recurse-submodules"],
        {
          env,
          // Large checkouts can take minutes; a deadline would strand a partial one.
          timeoutMs: null,
        },
      );
    }).pipe(
      Effect.onError(() =>
        runGit("removeWorktree", cwd, ["worktree", "remove", "--force", "--", location]).pipe(
          Effect.ignore,
        ),
      ),
    );
  }, Effect.uninterruptible);

  const exportToWorktree = Effect.fn("KitchenExport.exportToWorktree")(function* (
    repository: Repository,
    root: string,
    name: string,
    objectiveId: string,
    files: ReadonlyArray<ExportFile>,
  ) {
    const { toplevel, base } = repository;
    const branch = `${EXPORT_FOLDER}/${name}`;
    const ref = `refs/heads/${branch}`;
    const exportPath = `${repository.prefix}${EXPORT_FOLDER}/${name}`;
    const subtree = yield* writeExportTree(toplevel, files).pipe(
      failingWith(`Git couldn't store the files. ${NOTHING_CHANGED}`),
    );
    const differentFiles = `The branch ${branch} already exists with other files. ${NOTHING_CHANGED} Rename or delete that branch to export these files again.`;
    const confirmExisting = (commit: string) =>
      readObject(toplevel, `${commit}:${exportPath}`).pipe(
        Effect.flatMap((tree) => (tree === subtree ? Effect.void : invalid(differentFiles))),
      );

    yield* Effect.gen(function* () {
      const existing = yield* readObject(toplevel, `${ref}^{commit}`);
      if (existing !== null) return yield* confirmExisting(existing);
      const tree = yield* graft(toplevel, base, exportPath.split("/"), subtree, "");
      const message = `Add Cookhouse deliverables\n\nObjective: ${objectiveId.replace(/[\p{Cc}\p{Cf}]+/gu, " ").slice(0, 160)}\nFiles: ${files.length}\n`;
      const commit = (yield* runGit(
        "commit",
        toplevel,
        [
          "commit-tree",
          "--no-gpg-sign",
          ...(base === null ? [] : ["-p", base]),
          "-m",
          message,
          tree,
        ],
        { env: EXPORT_IDENTITY },
      )).stdout.trim();
      // An empty old value makes this create-only, so a branch made meanwhile is never moved.
      const created = yield* runGit(
        "createBranch",
        toplevel,
        ["update-ref", "-m", "cookhouse: export", ref, commit, ""],
        { allowNonZeroExit: true },
      );
      if (created.exitCode === 0) return;
      const raced = yield* readObject(toplevel, `${ref}^{commit}`);
      if (raced === null) {
        return yield* invalid(
          `Couldn't create the branch ${branch}. Another branch may use part of that name. ${NOTHING_CHANGED}`,
        );
      }
      yield* confirmExisting(raced);
    }).pipe(failingWith(`Couldn't create the branch ${branch}. ${NOTHING_CHANGED}`));

    const worktrees = yield* listWorktrees(toplevel).pipe(
      failingWith(
        `Git couldn't list this project's worktrees. The branch ${branch} holds the files.`,
      ),
    );
    const checkedOut = worktrees.find((worktree) => worktree.branch === ref);
    if (checkedOut !== undefined) {
      if (
        checkedOut.prunable ||
        !(yield* fileSystem.exists(checkedOut.path).pipe(Effect.orElseSucceed(() => false)))
      ) {
        return yield* invalid(
          `The worktree for ${branch} was deleted. Run "git worktree prune" in the project, then export again.`,
        );
      }
      return { worktree: checkedOut.path, branch, exportPath };
    }

    const parent = resolveWorktreesDirectory(
      (yield* settings.getSettings.pipe(Effect.orElseSucceed(() => ({ worktreesDirectory: "" }))))
        .worktreesDirectory,
      config.worktreesDir,
      path,
      yield* HostProcess.HomeDirectory,
    );
    if (parent === null) {
      return yield* invalid(
        `The worktree location must be an absolute folder on this machine, not a drive root. Change it in Settings → Worktrees. The branch ${branch} holds the files.`,
      );
    }
    const registered = new Set(worktrees.map((worktree) => worktree.path));
    const preferred = path.join(
      parent,
      path.basename(root) || "project",
      `${EXPORT_FOLDER}-${name}`,
    );
    let location = preferred;
    for (let suffix = 2; ; suffix++) {
      const taken =
        registered.has(location) ||
        (yield* fileSystem.exists(location).pipe(Effect.orElseSucceed(() => true)));
      if (!taken) break;
      if (suffix > 50) {
        return yield* invalid(
          `Couldn't find a free folder for the worktree. The branch ${branch} holds the files.`,
        );
      }
      location = `${preferred}-${suffix}`;
    }
    yield* addWorktree(toplevel, location, branch).pipe(
      failingWith(
        `Couldn't create a worktree for ${branch}. The branch holds the files, and your checkout was not changed.`,
      ),
    );
    return { worktree: location, branch, exportPath };
  });

  const isMissing = (error: PlatformError.PlatformError) => error.reason._tag === "NotFound";

  /** True when every exported file is there unchanged, as a plain file reached without links. */
  const holdsExport = Effect.fn("KitchenExport.holdsExport")(function* (
    target: string,
    files: ReadonlyArray<ExportFile>,
  ) {
    if ((yield* fileSystem.lstat(target)).type !== "Directory") return false;
    const realTarget = yield* fileSystem.realPath(target);
    for (const file of files) {
      const filePath = path.join(realTarget, ...file.path.split("/"));
      const matches = yield* Effect.gen(function* () {
        if ((yield* fileSystem.lstat(filePath)).type !== "File") return false;
        if ((yield* fileSystem.realPath(filePath)) !== filePath) return false;
        return sameBytes(yield* fileSystem.readFile(filePath), file.bytes);
      }).pipe(Effect.orElseSucceed(() => false));
      if (!matches) return false;
    }
    return true;
  });

  const exportToFolder = Effect.fn("KitchenExport.exportToFolder")(
    function* (root: string, name: string, files: ReadonlyArray<ExportFile>) {
      const parent = path.join(root, EXPORT_FOLDER);
      const target = path.join(parent, name);
      const display = `${EXPORT_FOLDER}/${name}`;
      const differentFiles = `${display} already exists with other files. ${NOTHING_CHANGED}`;

      const existingParent = yield* fileSystem.lstat(parent).pipe(
        Effect.map((info) => info.type),
        Effect.catchTags({
          PlatformError: (error) => (isMissing(error) ? Effect.succeed(null) : Effect.fail(error)),
        }),
      );
      if (existingParent === null) {
        yield* fileSystem.makeDirectory(parent).pipe(
          Effect.catchTags({
            PlatformError: (error) =>
              error.reason._tag === "AlreadyExists" ? Effect.void : Effect.fail(error),
          }),
        );
      }
      const parentType = existingParent ?? (yield* fileSystem.lstat(parent)).type;
      if (parentType === "SymbolicLink") {
        return yield* invalid(
          `The project's ${EXPORT_FOLDER} folder is a link, and exports never write through links. ${NOTHING_CHANGED}`,
        );
      }
      if (parentType !== "Directory") {
        return yield* invalid(
          `The project has a file named ${EXPORT_FOLDER} where exports go. Rename it to export. ${NOTHING_CHANGED}`,
        );
      }

      const confirmExisting = holdsExport(target, files).pipe(
        Effect.flatMap((holds) => (holds ? Effect.void : invalid(differentFiles))),
      );
      const targetExists = yield* fileSystem.lstat(target).pipe(
        Effect.as(true),
        Effect.catchTags({
          PlatformError: (error) => (isMissing(error) ? Effect.succeed(false) : Effect.fail(error)),
        }),
      );
      if (targetExists) {
        yield* confirmExisting;
        return target;
      }

      // Written beside the target and renamed in one step, so the folder appears complete or not at all.
      const staging = path.join(
        parent,
        `.${name}-${Hex.encode(yield* random.randomBytes(6))}.partial`,
      );
      yield* fileSystem.makeDirectory(staging);
      const written = yield* Effect.gen(function* () {
        const folders = new Set<string>();
        for (const file of files) {
          const segments = file.path.split("/");
          for (let depth = 1; depth < segments.length; depth++) {
            const folder = path.join(staging, ...segments.slice(0, depth));
            if (folders.has(folder)) continue;
            // Not recursive: an entry that appeared in the fresh folder is never reused.
            yield* fileSystem.makeDirectory(folder);
            folders.add(folder);
          }
          // `wx` creates only; it never follows or replaces what is already at the path.
          yield* fileSystem.writeFile(path.join(staging, ...segments), file.bytes, { flag: "wx" });
        }
        if ((yield* fileSystem.realPath(staging)) !== staging) {
          return yield* invalid(
            `The export folder changed while it was written. ${NOTHING_CHANGED}`,
          );
        }
        // A failed rename is a lost race only when the target now exists.
        return yield* fileSystem.rename(staging, target).pipe(
          Effect.as(true),
          Effect.catchTags({
            PlatformError: (error) =>
              fileSystem.lstat(target).pipe(
                Effect.as(false),
                Effect.mapError(() => error),
              ),
          }),
        );
      }).pipe(Effect.ensuring(fileSystem.remove(staging, { recursive: true }).pipe(Effect.ignore)));
      // Another export of these files may have finished first.
      if (!written) yield* confirmExisting;
      return target;
    },
    failingWith(`Couldn't write the export folder. ${NOTHING_CHANGED}`),
  );

  const publish: KitchenExport["Service"]["publish"] = Effect.fn("KitchenExport.publish")(
    function* (input) {
      const files = yield* validateFiles(input.files);
      const objectiveId = input.objectiveId.trim();
      if (objectiveId === "" || objectiveId.length > 160) {
        return yield* invalid("Choose the objective whose files to export.");
      }
      yield* Effect.annotateCurrentSpan({ "cookhouse.export.files": files.length });
      const root = yield* resolveRoot(input.workspaceRoot);
      const name = yield* exportName(input.projectId, objectiveId, files);
      const paths = files.map((file) => file.path);
      return yield* locks.withLock(
        root,
        Effect.gen(function* () {
          const repository = yield* detectRepository(root);
          if (repository === null) {
            return {
              directory: yield* exportToFolder(root, name, files),
              branch: null,
              files: paths,
            };
          }
          const exported = yield* exportToWorktree(repository, root, name, objectiveId, files);
          return {
            directory: path.join(exported.worktree, ...exported.exportPath.split("/")),
            branch: exported.branch,
            files: paths,
          };
        }),
      );
    },
    Effect.scoped,
  );

  return KitchenExport.of({ publish });
});

export const layer = Layer.effect(KitchenExport, make);
