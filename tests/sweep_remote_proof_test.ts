import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { makeTempDir } from "./helpers.ts";
import { pathExists } from "@/runtime.ts";
import { join } from "@std/path";
import { runSweep, type SweepOptions } from "@/sweep.ts";
import {
  addWorktree,
  fakeGh,
  g,
  makeRepoWithMain,
  mergedPr,
  pathsFor,
  removeTempDir,
  sha,
} from "./sweep_helpers.ts";

// The remote proof tier: a squash- or rebase-merged PR leaves `main` moved on,
// so no offline tier can see it, and `gh` is asked whether the PR was merged.
// A scripted `gh` keeps these tests hermetic.

/**
 * A pushed feature branch whose PR was squash-merged: main gained an unrelated
 * commit too, so tree equality and ancestry both fail offline.
 */
async function squashMergedBranch(dir: string, branch: string) {
  const work = await makeRepoWithMain(dir, "a");
  const wt = await addWorktree(work, dir, branch);
  await writeFile(join(wt, "a.txt"), "feature\n");
  await g.run(["add", "."], wt);
  assert((await g.run(["commit", "-m", "feature"], wt)).code === 0);
  assert((await g.run(["push", "origin", branch], wt)).code === 0);

  const seed = join(dir, "a-seed");
  await writeFile(join(seed, "a.txt"), "feature\n");
  await writeFile(join(seed, "b.txt"), "someone else's work\n");
  await g.run(["add", "."], seed);
  assert((await g.run(["commit", "-m", "squash"], seed)).code === 0);
  assert((await g.run(["push", join(dir, "a.git"), "main"], seed)).code === 0);
  await g.run(["fetch", "--prune"], work);
  return { work, wt, prHead: await sha(wt, "HEAD") };
}

async function sweep(dir: string, options: SweepOptions) {
  return await runSweep(
    g,
    { repositories: [{ name: "a", url: "u" }] },
    pathsFor(dir),
    options,
  );
}

test("offline and empty GitHub searches report only the missing merge proof", async () => {
  const dir = await makeTempDir();
  try {
    await squashMergedBranch(dir, "feat/squashed");
    for (const gh of [undefined, fakeGh({ stdout: "[]" })]) {
      const [row] = await sweep(dir, { dryRun: true, gh });
      assert.equal(row.kind, "SKIP_NOT_MERGED");
      assert.equal(row.detail, "no merge proof against origin/main");
    }
  } finally {
    await removeTempDir(dir);
  }
});

test("a merged PR whose head is the branch tip is proven", async () => {
  const dir = await makeTempDir();
  try {
    const { wt, prHead } = await squashMergedBranch(dir, "feat/squashed");
    const gh = mergedPr(7, prHead);
    const rows = await sweep(dir, { dryRun: true, gh });
    assert.deepEqual(rows[0].kind, "WOULD_REMOVE");
    assert.deepEqual(rows[0].detail, "PR #7 merged, tip == PR head");
    assert(await pathExists(wt), "dry-run leaves the worktree");
    // Only merged PRs into the default branch count.
    const args = gh.calls[0];
    assert.deepEqual(args.slice(0, 2), ["pr", "list"]);
    assert.deepEqual(args[args.indexOf("--head") + 1], "feat/squashed");
    assert.deepEqual(args[args.indexOf("--base") + 1], "main");
    assert.deepEqual(args[args.indexOf("--state") + 1], "merged");
  } finally {
    await removeTempDir(dir);
  }
});

test("a rebased local tip with the PR head's tree is proven", async () => {
  const dir = await makeTempDir();
  try {
    const { wt, prHead } = await squashMergedBranch(dir, "feat/rebased-tip");
    // Reword locally: a new SHA, the same tree, as after a local rebase.
    assert(
      (await g.run(["commit", "--amend", "-m", "feature, reworded"], wt))
        .code === 0,
    );
    assert((await sha(wt, "HEAD")) !== prHead, "tip must differ from PR head");

    const gh = mergedPr(9, prHead);
    const rows = await sweep(dir, { dryRun: true, gh });
    assert.deepEqual(rows[0].kind, "WOULD_REMOVE");
    assert.deepEqual(rows[0].detail, "PR #9 merged, tip tree == PR head");
  } finally {
    await removeTempDir(dir);
  }
});

test("work added after the PR merged is never proven", async () => {
  const dir = await makeTempDir();
  try {
    const { wt, prHead } = await squashMergedBranch(dir, "feat/more-work");
    await writeFile(join(wt, "c.txt"), "started after the merge\n");
    await g.run(["add", "."], wt);
    assert((await g.run(["commit", "-m", "more"], wt)).code === 0);

    const gh = mergedPr(7, prHead);
    const rows = await sweep(dir, { dryRun: true, gh });
    assert.deepEqual(rows[0].kind, "SKIP_NOT_MERGED");
    assert(await pathExists(wt), "worktree with new work survives");
  } finally {
    await removeTempDir(dir);
  }
});

test("a PR head that is a different commit is not proof", async () => {
  const dir = await makeTempDir();
  try {
    await squashMergedBranch(dir, "feat/other-pr");
    const unrelated = "0".repeat(40);
    const gh = mergedPr(3, unrelated);
    const rows = await sweep(dir, { dryRun: true, gh });
    assert.deepEqual(rows[0].kind, "SKIP_NOT_MERGED");
  } finally {
    await removeTempDir(dir);
  }
});

test("a failed GitHub lookup explains why sweep kept the branch", async () => {
  const dir = await makeTempDir();
  try {
    const { wt } = await squashMergedBranch(dir, "feat/gh-down");
    const cases = [
      [fakeGh({ code: 1, stderr: "gh: not logged in" }), "gh: not logged in"],
      [
        fakeGh({ code: 1, stderr: "API rate limit exceeded\nTry later" }),
        "API rate limit exceeded Try later",
      ],
      [fakeGh({ code: 2 }), "gh exited 2"],
      [fakeGh(new Error("spawn gh ENOENT")), "spawn gh ENOENT"],
      [fakeGh({ stdout: "not json" }), "invalid gh pr list output"],
    ] as const;
    for (const [gh, reason] of cases) {
      const [row] = await sweep(dir, { dryRun: true, gh });
      assert.equal(row.kind, "SKIP_NOT_MERGED");
      assert.equal(
        row.detail,
        `no merge proof against origin/main (GitHub lookup failed: ${reason})`,
      );
    }
    assert(await pathExists(wt));
  } finally {
    await removeTempDir(dir);
  }
});

test("the dirty-tree gate still applies to a PR-proven branch", async () => {
  const dir = await makeTempDir();
  try {
    const { wt, prHead } = await squashMergedBranch(dir, "feat/dirty-pr");
    await writeFile(join(wt, "scratch.md"), "notes\n");
    const gh = mergedPr(7, prHead);
    const rows = await sweep(dir, { gh });
    assert.deepEqual(rows[0].kind, "SKIP_DIRTY");
    assert(await pathExists(join(wt, "scratch.md")), "untracked file survives");
  } finally {
    await removeTempDir(dir);
  }
});

test("a real sweep fetches a PR head it lacks; a dry run does not", async () => {
  const dir = await makeTempDir();
  try {
    const { work, wt } = await squashMergedBranch(dir, "feat/lost-head");
    // The PR's own head commit, reachable only through refs/pull/5/head: same
    // tree as the branch, different SHA, and absent from the local clone.
    const seed = join(dir, "a-seed");
    await g.run(["checkout", "--detach", "HEAD~1"], seed);
    await writeFile(join(seed, "a.txt"), "feature\n");
    await g.run(["add", "."], seed);
    assert((await g.run(["commit", "-m", "pr head"], seed)).code === 0);
    const prHead = await sha(seed, "HEAD");
    assert(
      (await g.run(["push", join(dir, "a.git"), "HEAD:refs/pull/5/head"], seed))
        .code === 0,
    );
    const gh = mergedPr(5, prHead);

    const preview = await sweep(dir, { dryRun: true, gh });
    assert.deepEqual(
      preview[0].kind,
      "SKIP_NOT_MERGED",
      "dry run must not fetch",
    );

    const rows = await sweep(dir, { gh });
    assert.deepEqual(rows[0].kind, "SKIPPED_REMOTE");
    assert.deepEqual(rows[0].detail, "PR #5 merged, tip tree == PR head");
    assert.deepEqual(await pathExists(wt), false, "tree gone from disk");
    assert(
      (
        await g.run(
          ["rev-parse", "--verify", "refs/heads/feat/lost-head"],
          work,
        )
      ).code !== 0,
      "local branch deleted",
    );
  } finally {
    await removeTempDir(dir);
  }
});
