import { test } from "node:test";
import assert from "node:assert/strict";
import { basename } from "@std/path";
import type { GitResult, GitRunner } from "@/git.ts";
import { runSweep, type SweepOptions } from "@/sweep.ts";
import { makeTempDir } from "./helpers.ts";
import {
  addMergedWorktree,
  g,
  makeRepoWithMain,
  pathsFor,
  removeTempDir,
} from "./sweep_helpers.ts";

// What a sweep costs and in what order it visits repositories: a dry run may
// overlap them, a real run must not.

const NAMES = ["a", "b", "c"];

/** Real git that records each call and which repository it ran against. */
function recording() {
  const calls: { repo: string; args: string[] }[] = [];
  const running = new Set<string>();
  const seen = { overlapped: false };
  const runner: GitRunner = {
    async run(args: string[], cwd = ""): Promise<GitResult> {
      // Calls inside a worktree belong to the repository that owns it.
      const repo = basename(cwd).replace(/^wt-feat-/, "");
      calls.push({ repo, args });
      seen.overlapped ||= [...running].some((other) => other !== repo);
      running.add(repo);
      const result = await g.run(args, cwd);
      running.delete(repo);
      return result;
    },
  };
  return { runner, calls, seen };
}

async function sweep(
  options: SweepOptions,
  arrange: (work: string, dir: string, name: string) => Promise<unknown>,
) {
  const dir = await makeTempDir();
  try {
    for (const name of NAMES) {
      await arrange(await makeRepoWithMain(dir, name), dir, name);
    }
    const spy = recording();
    const rows = await runSweep(
      spy.runner,
      { repositories: NAMES.map((name) => ({ name, url: "u" })) },
      pathsFor(dir),
      { includeRoot: false, ...options },
    );
    return { rows, ...spy };
  } finally {
    await removeTempDir(dir);
  }
}

const withWorktree = (work: string, dir: string, name: string) =>
  addMergedWorktree(work, dir, `feat/${name}`);

test("a repository without worktrees costs two git processes", async () => {
  const { rows, calls } = await sweep({ dryRun: true }, async () => {});
  assert.deepEqual(rows, []);
  assert.deepEqual(
    calls
      .filter((call) => call.repo === "a")
      .map((call) => call.args[0])
      .sort(),
    ["symbolic-ref", "worktree"],
  );
});

test("a dry run judges repositories side by side, in order", async () => {
  const { rows, seen } = await sweep({ dryRun: true }, withWorktree);
  assert.deepEqual(
    rows.map((row) => [row.name, row.kind]),
    NAMES.map((name) => [name, "WOULD_REMOVE"]),
  );
  assert.deepEqual(seen.overlapped, true);
});

test("a real sweep finishes each repository before the next", async () => {
  const { rows, calls, seen } = await sweep({}, withWorktree);
  assert.deepEqual(
    rows.map((row) => [row.name, row.kind]),
    NAMES.map((name) => [name, "SKIPPED_REMOTE"]),
  );
  assert.deepEqual(seen.overlapped, false);
  const visits = calls
    .map((call) => call.repo)
    .filter((repo, i, all) => repo !== all[i - 1]);
  assert.deepEqual(visits, NAMES);
});
