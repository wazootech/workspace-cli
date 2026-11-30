import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "@std/path";
import { hasRef } from "@/git.ts";
import { runSweep, type SweepOptions } from "@/sweep.ts";
import { makeTempDir } from "./helpers.ts";
import {
  addWorktree,
  advanceMain,
  commitFile,
  g,
  makeRepoWithMain,
  pathsFor,
  removeTempDir,
  slash,
} from "./sweep_helpers.ts";

// What a sweep compares, and against what: configuration must not hide a
// difference, and no other ref may stand in for the default branch.

interface Repo {
  dir: string;
  work: string;
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await g.run(args, cwd);
  assert.deepEqual(result.code, 0, `${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/** Sweep one repository for real, and report each row and surviving branch. */
async function sweepAfter(
  arrange: (repo: Repo) => Promise<unknown>,
  options: SweepOptions = {},
) {
  const dir = await makeTempDir();
  try {
    const work = await makeRepoWithMain(dir, "a");
    await arrange({ dir, work });
    const rows = await runSweep(
      g,
      { repositories: [{ name: "a", url: "u" }] },
      pathsFor(dir),
      options,
    );
    const kept: Record<string, boolean> = {};
    for (const name of ["main", "work"]) {
      kept[name] = await hasRef(g, work, `refs/heads/${name}`);
    }
    return { rows, kept };
  } finally {
    await removeTempDir(dir);
  }
}

async function assertUnmergedKept(arrange: (repo: Repo) => Promise<unknown>) {
  const { rows, kept } = await sweepAfter(arrange);
  assert.deepEqual(
    [rows[0].kind, rows[0].detail, kept.work],
    ["SKIP_NOT_MERGED", "no merge proof against origin/main", true],
  );
}

/** Point the gitlink `sub` at another commit, without a submodule checkout. */
async function commitGitlink(cwd: string): Promise<void> {
  const head = await git(cwd, "rev-parse", "HEAD");
  const entry = `160000,${head},sub`;
  await git(cwd, "update-index", "--add", "--cacheinfo", entry);
  // Spelled out, so that the commit itself ignores nothing.
  const see = ["-c", "diff.ignoreSubmodules=none"];
  await git(
    cwd,
    ...see,
    "-c",
    "submodule.sub.ignore=none",
    "commit",
    "-m",
    "s",
  );
}

/** A branch whose only commit moves a submodule that main also has. */
async function bumpSubmodule({ dir, work }: Repo, ignore?: string) {
  const seed = join(dir, "a-seed");
  if (ignore) {
    const modules = `[submodule "sub"]\n\tpath = sub\n\turl = ./x\n\t${ignore}\n`;
    await writeFile(join(seed, ".gitmodules"), modules);
    await git(seed, "add", ".gitmodules");
  }
  await commitGitlink(seed);
  await git(seed, "push", join(dir, "a.git"), "main");
  await git(work, "pull", "--ff-only");
  await commitGitlink(await addWorktree(work, dir, "work"));
}

test("diff.ignoreSubmodules cannot hide an unmerged submodule", () =>
  assertUnmergedKept(async (repo) => {
    await bumpSubmodule(repo);
    await git(repo.work, "config", "diff.ignoreSubmodules", "all");
  }));

test("a committed .gitmodules cannot hide an unmerged submodule", () =>
  assertUnmergedKept((repo) => bumpSubmodule(repo, "ignore = all")));

test("a textconv driver cannot hide an unmerged change", () =>
  assertUnmergedKept(async ({ dir, work }) => {
    const wt = await addWorktree(work, dir, "work");
    await commitFile(wt, "notes.txt");
    const seed = join(dir, "a-seed");
    await writeFile(join(seed, "notes.txt"), "someone else's\n");
    await git(seed, "add", ".");
    await git(seed, "commit", "-m", "other notes");
    await git(seed, "push", join(dir, "a.git"), "main");
    await git(work, "config", "diff.same.textconv", "echo same #");
    const attributes = join(work, ".git", "info", "attributes");
    await writeFile(attributes, "notes.txt diff=same\n");
  }));

test("a local branch named origin/main is not the baseline", () =>
  assertUnmergedKept(async ({ dir, work }) => {
    await commitFile(await addWorktree(work, dir, "work"), "unmerged.txt");
    await git(work, "remote", "set-head", "origin", "-d");
    await git(work, "branch", "origin/main", "work");
  }));

test("a tag named main is not the fallback baseline", async () => {
  const { rows, kept } = await sweepAfter(async ({ dir, work }) => {
    await commitFile(await addWorktree(work, dir, "work"), "unmerged.txt");
    // The remote renames its default branch; origin/HEAD is left dangling.
    await git(join(dir, "a.git"), "branch", "-m", "main", "trunk");
    await git(work, "tag", "main", "work");
  });
  assert.deepEqual(
    [rows[0].kind, rows[0].detail, kept.work],
    ["SKIP_NOT_MERGED", "no merge proof against main", true],
  );
});

/** The default branch, with work of its own, checked out in a linked worktree. */
async function shadowedDefault({ dir, work }: Repo): Promise<string> {
  await git(work, "switch", "-c", "parked");
  const wt = join(dir, "wt-default");
  await git(work, "worktree", "add", wt, "main");
  await commitFile(wt, "on-main.txt");
  await git(wt, "push", "origin", "main");
  await git(work, "branch", "origin/main", "main");
  return wt;
}

test("a shadowing branch leaves the default branch untouchable", async () => {
  for (const force of [false, true]) {
    let wt = "";
    const { rows, kept } = await sweepAfter(
      async (repo) => (wt = await shadowedDefault(repo)),
      { force },
    );
    assert.deepEqual(
      [rows[0].kind, rows[0].branch, slash(rows[0].worktree ?? ""), kept.main],
      ["SKIP_DEFAULT", "main", slash(wt), true],
    );
  }
});

test("merged work is still swept beside a branch named origin/main", async () => {
  const { rows, kept } = await sweepAfter(async ({ dir, work }) => {
    const wt = await addWorktree(work, dir, "work");
    await commitFile(wt, "landed.txt");
    await git(wt, "push", "origin", "HEAD:main");
    await advanceMain(dir, "a");
    await git(work, "branch", "origin/main", "main");
  });
  assert.deepEqual(
    [rows[0].kind, rows[0].detail, kept.work],
    ["SKIPPED_REMOTE", "contained in origin/main", false],
  );
});
