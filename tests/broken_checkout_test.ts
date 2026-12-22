import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "@std/path";
import type { GitResult, GitRunner } from "@/git.ts";
import { REJECTED_GIT_DIR } from "@/git-dir.ts";
import { collectStatus, hasErrors } from "@/status.ts";
import { runSweep } from "@/sweep.ts";
import { runUpdate } from "@/update.ts";
import { pathExists } from "@/runtime.ts";
import { makeTempDir } from "./helpers.ts";
import { git, put } from "./origin_head_helpers.ts";
import {
  addMergedWorktree,
  advanceMain,
  g,
  makeRepoWithMain,
  removeTempDir,
  sha,
} from "./sweep_helpers.ts";

// A checkout git rejects sits inside a repository git would answer for instead.
// Nothing may report or change that repository under the checkout's name.

const manifest = { repositories: [{ name: "a", url: "u" }] };
const only = { includeRoot: false };
const remove = (work: string, path: string) =>
  rm(join(work, ".git", path), { recursive: true });

const DAMAGE: [string, (work: string) => Promise<unknown>][] = [
  ["no HEAD", (w) => remove(w, "HEAD")],
  ["a junk HEAD", (w) => put(w, "HEAD", "junk\n")],
  ["no objects", (w) => remove(w, "objects")],
  ["no refs", (w) => remove(w, "refs")],
  ["a commondir leading nowhere", (w) => put(w, "commondir", "../gone\n")],
  [
    "an empty .git directory",
    async (w) => {
      await rm(join(w, ".git"), { recursive: true });
      await mkdir(join(w, ".git"));
    },
  ],
];

interface Nest {
  dir: string;
  root: string;
  work: string;
  paths: { root: string; repositoriesDirectory: string };
}

/** A checkout at `repos/a` inside a workspace root that is a repository. */
async function inNest(body: (nest: Nest) => Promise<unknown>) {
  const dir = await makeTempDir();
  try {
    const root = await makeRepoWithMain(dir, "root");
    await makeRepoWithMain(dir, "a");
    const repositoriesDirectory = join(root, "repos");
    const work = join(repositoriesDirectory, "a");
    await git(dir, "clone", join(dir, "a.git"), work);
    const paths = { root, repositoriesDirectory };
    await body({ dir, root, work, paths });
  } finally {
    await removeTempDir(dir);
  }
}

function recording(): GitRunner & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    run(args: string[], cwd?: string): Promise<GitResult> {
      calls.push(args.join(" "));
      return g.run(args, cwd);
    },
  };
}

for (const [name, damage] of DAMAGE) {
  test(`check and update refuse a checkout with ${name}`, () =>
    inNest(async ({ dir, root, work, paths }) => {
      await damage(work);
      await advanceMain(dir, "root");
      const before = await sha(root, "HEAD");

      const rows = await collectStatus(g, manifest, paths, only);
      assert.deepEqual(rows, [
        {
          name: "a",
          path: work,
          defaultBranch: undefined,
          state: "ERROR",
          detail: REJECTED_GIT_DIR,
        },
      ]);
      assert.equal(hasErrors(rows), true);

      const runner = recording();
      for (const dryRun of [true, false]) {
        const options = { ...only, dryRun };
        assert.deepEqual(await runUpdate(runner, manifest, paths, options), [
          { kind: "INVALID", name: "a", detail: REJECTED_GIT_DIR },
        ]);
      }
      assert.deepEqual(
        [...new Set(runner.calls)],
        ["rev-parse --resolve-git-dir .git"],
      );
      assert.equal(await sha(root, "HEAD"), before);
    }));

  test(`sweep leaves the enclosing worktrees alone: ${name}`, () =>
    inNest(async ({ dir, root, work, paths }) => {
      const worktree = await addMergedWorktree(root, dir, "landed");
      await damage(work);

      for (const force of [false, true]) {
        const options = { ...only, force, deleteRemote: true };
        assert.deepEqual(await runSweep(g, manifest, paths, options), [
          { kind: "SKIP_UNREADABLE", name: "a", detail: REJECTED_GIT_DIR },
        ]);
      }
      assert.equal(await pathExists(worktree), true);
      assert.ok(await sha(root, "refs/heads/landed"));
    }));
}

test("a broken workspace root is an error row, not a missing one", () =>
  inNest(async ({ root, work, paths }) => {
    await remove(work, "HEAD");
    const inner = { root: work, repositoriesDirectory: paths.root };
    const [row] = await collectStatus(g, { repositories: [] }, inner);
    assert.deepEqual(
      [row.name, row.state, row.detail],
      ["(workspace root)", "ERROR", REJECTED_GIT_DIR],
    );
    assert.ok(await sha(root, "HEAD"));
  }));

test("a broken unmanaged checkout is not reported as its parent", () =>
  inNest(async ({ work, paths }) => {
    await remove(work, "HEAD");
    const rows = await collectStatus(g, { repositories: [] }, paths, {
      includeRoot: false,
    });
    assert.deepEqual(
      rows.map((r) => [r.name, r.state, r.branch, r.unmanaged]),
      [["(unmanaged) a", "ERROR", undefined, true]],
    );
  }));

test("an unusual .git that git accepts costs one question and passes", () =>
  inNest(async ({ work, paths }) => {
    await put(work, "HEAD", "ref: refs/heads/main\r\n");
    const runner = recording();
    const [row] = await collectStatus(runner, manifest, paths, only);
    assert.deepEqual([row.state, row.branch], ["CLEAN", "main"]);
    const asked = runner.calls.filter((c) => c.includes("--resolve-git-dir"));
    assert.equal(asked.length, 1);
  }));

test("a linked worktree checkout is read as before", () =>
  inNest(async ({ dir, work, paths }) => {
    const host = join(dir, "a");
    await rm(work, { recursive: true });
    await git(host, "switch", "-c", "parked");
    await git(host, "worktree", "add", work, "main");
    const runner = recording();
    const [row] = await collectStatus(runner, manifest, paths, only);
    assert.deepEqual([row.state, row.branch], ["CLEAN", "main"]);
    assert.deepEqual(
      runner.calls.filter((c) => c.includes("--resolve-git-dir")),
      [],
    );
  }));

test("a broken pointer file still reports git's own message", () =>
  inNest(async ({ work, paths }) => {
    await rm(join(work, ".git"), { recursive: true });
    await writeFile(join(work, ".git"), "gitdir: ../nowhere\n");
    // The wording varies between git versions, so ask this one.
    const own = await g.run(["status"], work);
    assert.match(own.stderr, /^fatal: /);
    const [row] = await collectStatus(g, manifest, paths, only);
    assert.deepEqual([row.state, row.detail], ["ERROR", own.stderr]);
    assert.deepEqual(await runSweep(g, manifest, paths, only), [
      { kind: "SKIP_UNREADABLE", name: "a", detail: REJECTED_GIT_DIR },
    ]);
  }));

test("sweep distinguishes a readable checkout without an origin default", () =>
  inNest(async ({ work, paths }) => {
    await git(work, "remote", "remove", "origin");
    assert.deepEqual(await runSweep(g, manifest, paths, only), [
      { kind: "SKIP_NO_DEFAULT", name: "a", detail: "no origin/HEAD" },
    ]);
  }));
