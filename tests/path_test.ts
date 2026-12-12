import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "@std/path";
import { makeTempDir, runCli } from "./helpers.ts";
import { run } from "@/cli.ts";
import { score } from "@/commands/path.ts";

test("score", async (t) => {
  await t.test("exact match returns 2", () => {
    assert.deepEqual(score("api", "api"), 2);
  });

  await t.test("case-insensitive exact match returns 1", () => {
    assert.deepEqual(score("API", "api"), 1);
    assert.deepEqual(score("Api", "api"), 1);
  });

  await t.test("substring match returns 0", () => {
    assert.deepEqual(score("my-api", "api"), 0);
    assert.deepEqual(score("api-server", "api"), 0);
    assert.deepEqual(score("worlds-api", "api"), 0);
  });

  await t.test("no match returns -1", () => {
    assert.deepEqual(score("web", "api"), -1);
    assert.deepEqual(score("api", "web"), -1);
    assert.deepEqual(score("api", "xyz"), -1);
  });

  await t.test("empty query matches empty name", () => {
    assert.deepEqual(score("", ""), 2);
  });

  await t.test("partial substring match", () => {
    assert.deepEqual(score("docs.wazoo.dev", "wazoo"), 0);
    assert.deepEqual(score("wazoo-api", "wazoo"), 0);
  });
});

interface Fixture {
  /** Directories to create, relative to the workspace root. */
  dirs: string[];
  repositories?: string[];
  /** Sub-workspace name to the repositories its own manifest declares. */
  workspaces?: Record<string, string[] | null>; // null means not cloned yet.
  /** Where the workspace root sits inside the temp directory. */
  rootAt?: string;
}

async function writeManifest(dir: string, body: object): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "workspace.json"),
    JSON.stringify({ schemaVersion: 4, owner: "acme", ...body }),
  );
}

/** Build a throwaway workspace and run `wspace path <args>` against it. */
async function runPath(fixture: Fixture, ...args: string[]) {
  const temp = await makeTempDir();
  const root = join(temp, fixture.rootAt ?? ".");
  const children = Object.entries(fixture.workspaces ?? {});
  const { log, error } = console;
  const stdout: string[] = [];
  const stderr: string[] = [];
  try {
    await writeManifest(root, {
      repositories: fixture.repositories ?? [],
      workspacesDirectory: "workspaces",
      workspaces: children.map(([name]) => name),
    });
    for (const [name, repositories] of children) {
      if (repositories === null) continue;
      const child = join(root, "workspaces", name);
      await mkdir(join(child, ".git"), { recursive: true });
      await writeManifest(child, { repositories });
    }
    for (const dir of fixture.dirs) {
      await mkdir(join(root, dir), { recursive: true });
    }
    console.log = (line: string) => void stdout.push(line);
    console.error = (line: string) => void stderr.push(line);
    const code = await run([
      "path",
      ...args,
      "--manifest",
      join(root, "workspace.json"),
    ]);
    // Report paths relative to the root, with one separator on every host.
    const local = (text: string) =>
      text.replaceAll(root, "").replaceAll("\\", "/").replace(/^\//, "");
    return {
      code,
      stdout: stdout.join("\n"),
      out: local(stdout.join("\n")),
      err: stderr.map((line) => line.replaceAll("\\", "/").trim()),
    };
  } finally {
    console.log = log;
    console.error = error;
    await rm(temp, { recursive: true, force: true });
  }
}

/** `engine` cloned in `repos/`, beside the worktree folder of the same name. */
const WITH_WORKTREE: Fixture = {
  repositories: ["engine"],
  dirs: ["repos/engine/.git", "worktrees/engine/fix"],
};

test("path prefers a declared checkout over a same-named directory", async () => {
  const result = await runPath(WITH_WORKTREE, "engine");
  assert.deepEqual([result.code, result.out], [0, "repos/engine"]);
  assert.deepEqual(result.err, []);
});

test("path prefers an exact declared name over substring matches", async () => {
  const result = await runPath(
    {
      repositories: ["api", "api-client"],
      dirs: ["repos/api/.git", "repos/api-client/.git"],
    },
    "api",
  );
  assert.deepEqual([result.code, result.out], [0, "repos/api"]);
});

test("path finds a repository declared by a sub-workspace", async () => {
  const result = await runPath(
    {
      workspaces: { team: ["engine"] },
      dirs: ["workspaces/team/repos/engine/.git", "worktrees/engine"],
    },
    "engine",
  );
  assert.deepEqual(
    [result.code, result.out],
    [0, "workspaces/team/repos/engine"],
  );
});

test("path finds a declared sub-workspace beside its worktree folder", async () => {
  const result = await runPath(
    { workspaces: { team: [] }, dirs: ["worktrees/team"] },
    "team",
  );
  assert.deepEqual([result.code, result.out], [0, "workspaces/team"]);
});

test("path fails when two declared checkouts share a name", async () => {
  const result = await runPath(
    {
      workspaces: { one: ["engine"], two: ["engine"] },
      dirs: [
        "workspaces/one/repos/engine/.git",
        "workspaces/two/repos/engine/.git",
        "worktrees/engine",
      ],
    },
    "engine",
  );
  assert.deepEqual([result.code, result.stdout], [1, ""]);
  assert.deepEqual(result.err, [
    'Multiple matches for "engine":',
    "workspaces/one/repos/engine",
    "workspaces/two/repos/engine",
    "worktrees/engine",
  ]);
});

test("path stays ambiguous unless the exact name is a checkout", async (t) => {
  const cases: [string, Fixture, string][] = [
    ["substring query", WITH_WORKTREE, "engin"],
    ["different case", WITH_WORKTREE, "Engine"],
    [
      "declared directory without .git",
      { repositories: ["engine"], dirs: ["repos/engine", "worktrees/engine"] },
      "engine",
    ],
    [
      "undeclared checkout",
      { dirs: ["repos/engine/.git", "worktrees/engine"] },
      "engine",
    ],
  ];
  for (const [name, fixture, query] of cases) {
    await t.test(name, async () => {
      const result = await runPath(fixture, query);
      assert.deepEqual([result.code, result.stdout], [1, ""]);
      assert.deepEqual(result.err.slice(1), [
        "repos/engine",
        "worktrees/engine",
      ]);
    });
  }
});

test("path --json keeps every match and lists the declared one first", async () => {
  const result = await runPath(
    {
      ...WITH_WORKTREE,
      dirs: [...WITH_WORKTREE.dirs, "archive/engine", "archive/engine-old"],
    },
    "engine",
    "--json",
  );
  const rows: { rel: string }[] = JSON.parse(result.stdout);
  assert.deepEqual(result.code, 0);
  assert.deepEqual(
    rows.map((row) => row.rel.replaceAll("\\", "/")),
    [
      "repos/engine",
      "archive/engine",
      "worktrees/engine",
      "archive/engine-old",
    ],
  );
});

test("path does not list the insides of .git", async () => {
  const result = await runPath(
    { dirs: [".git/hooks", "tools/hooks"] },
    "hooks",
  );
  assert.deepEqual([result.code, result.out], [0, "tools/hooks"]);
});

test("path still matches a dot-named repository by substring", async () => {
  const result = await runPath(
    { repositories: [".github"], dirs: ["repos/.github/.git"] },
    "github",
  );
  assert.deepEqual([result.code, result.out], [0, "repos/.github"]);
});

test("path searches a workspace that sits under node_modules", async () => {
  const result = await runPath(
    { rootAt: "node_modules/ws", dirs: ["tools/hooks", "node_modules/hooks"] },
    "hooks",
  );
  assert.deepEqual([result.code, result.out], [0, "tools/hooks"]);
});

test("path --workspace limits exact and fuzzy matches to the selected child", async () => {
  const fixture = {
    repositories: ["engine"],
    workspaces: { one: ["engine"], two: ["engine"] },
    dirs: [
      "repos/engine/.git",
      "workspaces/one/repos/engine/.git",
      "workspaces/two/repos/engine/.git",
      "workspaces/two/tools/engine-old",
    ],
  };
  const exact = await runPath(fixture, "engine", "--workspace", "two");
  assert.deepEqual([exact.code, exact.out], [0, "workspaces/two/repos/engine"]);
  const fuzzy = await runPath(fixture, "engin", "--workspace", "two", "--json");
  assert.equal(fuzzy.code, 0);
  const rows: { rel: string }[] = JSON.parse(fuzzy.stdout);
  assert.deepEqual(
    rows.map((row) => row.rel.replaceAll("\\", "/")),
    ["workspaces/two/repos/engine", "workspaces/two/tools/engine-old"],
  );
});

test("path never falls back to root for an unknown workspace", async () => {
  const result = await runPath(
    WITH_WORKTREE,
    "engine",
    "--workspace",
    "missing",
  );
  assert.deepEqual([result.code, result.stdout], [1, ""]);
  assert.match(result.err.join(" "), /missing/);
});

test(
  "path keeps sibling matches when a directory is unreadable",
  {
    skip: process.platform === "win32" || process.getuid?.() === 0,
  },
  async () => {
    const root = await makeTempDir();
    const locked = join(root, "locked");
    try {
      await writeManifest(root, { repositories: [] });
      await mkdir(locked, { mode: 0 });
      await mkdir(join(root, "tools", "engine"), { recursive: true });
      const result = await runCli([
        "path",
        "engine",
        "--manifest",
        join(root, "workspace.json"),
      ]);
      assert.deepEqual(
        [result.code, result.stdout.trim()],
        [0, join(root, "tools", "engine")],
      );
    } finally {
      await chmod(locked, 0o700);
      await rm(root, { recursive: true, force: true });
    }
  },
);

test("help aligns check and documents path scoping", async () => {
  const { stdout } = await runCli(["--help"]);
  assert.match(stdout, /^  wspace check /m);
  assert.match(stdout, /^  wspace path .*\[--workspace <name>\]/m);
});

test("path excludes the selected root and its manifest file", async () => {
  const result = await runPath(
    { workspaces: { workspace: [] }, dirs: [] },
    "workspace",
    "--workspace",
    "workspace",
  );
  assert.deepEqual([result.code, result.stdout], [1, ""]);
  assert.deepEqual(result.err, ['No match for "workspace"']);
});

test("path reports a declared workspace that is not cloned yet", async () => {
  const result = await runPath(
    { ...WITH_WORKTREE, workspaces: { team: null } },
    "engine",
    "--workspace",
    "team",
  );
  assert.deepEqual([result.code, result.stdout], [1, ""]);
  assert.deepEqual(result.err, ['Workspace "team" not found']);
});
