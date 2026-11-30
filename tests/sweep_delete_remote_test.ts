import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "@std/path";
import { run } from "@/cli.ts";
import type { GitRunner } from "@/git.ts";
import { runSweep, type SweepOptions } from "@/sweep.ts";
import { makeTempDir } from "./helpers.ts";
import { commitOn, during, failing, git } from "./sweep_delete_helpers.ts";
import {
  addMergedWorktree,
  addWorktree,
  commitFile,
  g,
  makeRepoWithMain,
  mergedPr,
  pathsFor,
  removeTempDir,
  sha,
} from "./sweep_helpers.ts";

// `--delete-remote` deletes a branch and nothing else, and only while it holds a
// commit the sweep judged.

interface Fixture {
  dir: string;
  work: string;
  /** The bare repository behind `origin`. */
  origin: string;
  tip: string;
}

async function withFixture<T>(use: (fixture: Fixture) => Promise<T>) {
  const dir = await makeTempDir();
  try {
    const work = await makeRepoWithMain(dir, "a");
    const wt = await addMergedWorktree(work, dir, "feat/x");
    const origin = join(dir, "a.git");
    return await use({ dir, work, origin, tip: await sha(wt, "HEAD") });
  } finally {
    await removeTempDir(dir);
  }
}

function sweep(
  { dir }: Fixture,
  options: SweepOptions = {},
  runner: GitRunner = g,
) {
  return runSweep(
    runner,
    { repositories: [{ name: "a", url: "u" }] },
    pathsFor(dir),
    { deleteRemote: true, ...options },
  );
}

/** Every ref on a bare repository, as `name sha`. */
async function refs(repo: string): Promise<string[]> {
  const format = "--format=%(refname) %(objectname)";
  return (await git(repo, "for-each-ref", format)).split("\n");
}

const refsNamed = async (repo: string, name: string) =>
  (await refs(repo)).filter((ref) => ref.split(" ")[0].endsWith(`/${name}`));

const pushBranch = ({ work }: Fixture) =>
  git(work, "push", "origin", "refs/heads/feat/x:refs/heads/feat/x");

/** Someone else adds a commit to the branch on a bare repository. */
async function pushMore(repo: string): Promise<string> {
  const late = await commitOn(repo, "refs/heads/feat/x");
  await git(repo, "update-ref", "refs/heads/feat/x", late);
  return late;
}

test("a tag named like a branch that is gone survives", () =>
  withFixture(async (fixture) => {
    const { work, origin, tip } = fixture;
    await git(work, "push", "origin", `${tip}:refs/tags/feat/x`);
    // A ref that only ends in the branch's name is not the branch either.
    await git(work, "push", "origin", `${tip}:refs/odd/refs/heads/feat/x`);
    const before = await refsNamed(origin, "feat/x");

    const [row] = await sweep(fixture);

    assert.deepEqual(before.length, 2);
    assert.deepEqual(await refsNamed(origin, "feat/x"), before);
    assert.deepEqual(
      [row.kind, row.detail],
      ["REMOVED", "contained in origin/main; origin/feat/x was already gone"],
    );
  }));

test("only the branch is deleted beside a tag of its name", () =>
  withFixture(async (fixture) => {
    const { work, origin, tip } = fixture;
    await pushBranch(fixture);
    await git(work, "push", "origin", `${tip}:refs/tags/feat/x`);

    const [row] = await sweep(fixture);

    assert.deepEqual(row.kind, "REMOVED");
    assert.deepEqual(await refsNamed(origin, "feat/x"), [
      `refs/tags/feat/x ${tip}`,
    ]);
  }));

for (const force of [false, true]) {
  const flag = force ? " (--force)" : "";

  test(`commits pushed after the merge keep the remote branch${flag}`, () =>
    withFixture(async (fixture) => {
      await pushBranch(fixture);
      const late = await pushMore(fixture.origin);

      const [row] = await sweep(fixture, { force });

      assert.deepEqual(row.kind, "SKIP_REMOTE_UNPROVEN");
      assert.match(row.detail ?? "", new RegExp(late.slice(0, 7)));
      assert.deepEqual(await sha(fixture.origin, "refs/heads/feat/x"), late);
    }));
}

test("--force deletes a remote branch at the listed commit", () =>
  withFixture(async (fixture) => {
    const { dir, work, origin } = fixture;
    const wt = await addWorktree(work, dir, "feat/wip");
    await commitFile(wt, "wip.txt");
    await git(wt, "push", "origin", "feat/wip");

    const rows = await sweep(fixture, { force: true });

    const row = rows.find((other) => other.branch === "feat/wip");
    assert.deepEqual(row?.kind, "REMOVED");
    assert.deepEqual(await refsNamed(origin, "feat/wip"), []);
  }));

test("a push that arrives just before the delete wins", () =>
  withFixture(async (fixture) => {
    await pushBranch(fixture);
    let late = "";
    const runner = during({
      at: "push --force-with-lease",
      when: "before",
      act: async () => (late = await pushMore(fixture.origin)),
    });

    const [row] = await sweep(fixture, {}, runner);

    assert.deepEqual(row.kind, "FAILED");
    assert.match(row.detail ?? "", /origin\/feat\/x delete failed: .*stale/s);
    assert.deepEqual(await sha(fixture.origin, "refs/heads/feat/x"), late);
  }));

test("a remote that cannot be read keeps the branch", () =>
  withFixture(async (fixture) => {
    await pushBranch(fixture);
    const runner = failing("ls-remote", "fatal: could not read from remote");

    const [row] = await sweep(fixture, {}, runner);

    assert.deepEqual(row.kind, "FAILED");
    assert.match(row.detail ?? "", /could not read from remote/);
    assert.deepEqual((await refsNamed(fixture.origin, "feat/x")).length, 1);
  }));

test("the branch is judged where a push would go", () =>
  withFixture(async (fixture) => {
    const { dir, work, tip } = fixture;
    const fork = join(dir, "fork.git");
    await git(dir, "clone", "--bare", fixture.origin, fork);
    await git(work, "push", fork, `${tip}:refs/heads/feat/x`);
    const late = await pushMore(fork);
    await git(work, "config", "remote.origin.pushurl", fork);

    const [row] = await sweep(fixture);

    assert.deepEqual(row.kind, "SKIP_REMOTE_UNPROVEN");
    assert.deepEqual(await sha(fork, "refs/heads/feat/x"), late);
  }));

test("a remote branch at the merged PR's head is deleted", () =>
  withFixture(async (fixture) => {
    const { dir, work, origin } = fixture;
    const wt = await addWorktree(work, dir, "feat/squashed");
    await commitFile(wt, "squashed.txt");
    await git(wt, "push", "origin", "feat/squashed");
    const head = await sha(wt, "HEAD");
    // Reworded after the push: the same tree under another commit.
    await git(wt, "commit", "--amend", "-m", "reworded");
    // Squash-merged, after someone else's commit, so only `gh` can tell.
    const seed = join(dir, "a-seed");
    await git(seed, "pull", "--ff-only", origin, "main");
    await writeFile(join(seed, "squashed.txt"), "squashed.txt\n");
    await writeFile(join(seed, "other.txt"), "someone else's\n");
    await git(seed, "add", ".");
    await git(seed, "commit", "-m", "squash");
    await git(seed, "push", origin, "main");

    const rows = await sweep(fixture, { gh: mergedPr(9, head) });

    const row = rows.find((other) => other.branch === "feat/squashed");
    assert.deepEqual(
      [row?.kind, row?.detail],
      ["REMOVED", "PR #9 merged, tip tree == PR head"],
    );
    assert.deepEqual(await refsNamed(origin, "feat/squashed"), []);
  }));

test("--strict fails on a remote branch that was kept", async () => {
  for (const [strict, code] of [
    [[], 0],
    [["--strict"], 1],
  ] as const) {
    await withFixture(async (fixture) => {
      const { dir, origin } = fixture;
      await pushBranch(fixture);
      await pushMore(origin);
      const manifest = join(dir, "workspace.json");
      const repositories = [{ name: "a", url: origin }];
      const config = { schemaVersion: 4, repositoriesDirectory: "." };
      await writeFile(manifest, JSON.stringify({ ...config, repositories }));
      const flags = ["--offline", "--delete-remote", "--manifest", manifest];
      assert.deepEqual(await run(["sweep", ...flags, ...strict]), code);
    });
  }
});
