import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "@std/path";
import { type GitRunner, hasRef } from "@/git.ts";
import { pathExists } from "@/runtime.ts";
import { runSweep, type SweepOptions } from "@/sweep.ts";
import { branchHistory } from "@/sweep-work.ts";
import { makeTempDir } from "./helpers.ts";
import {
  addWorktree,
  advanceMain,
  commitFile,
  fakeGh,
  g,
  makeRepoWithMain,
  mergeCommit,
  mergedPr,
  pathsFor,
  rebaseMerge,
  removeTempDir,
  sha,
} from "./sweep_helpers.ts";

// A branch that has done no work is contained in the default branch exactly as a
// merged one is. Every sweep here is real, so a wrong answer deletes something.

const BRANCH = "feat/x";

interface Repo {
  dir: string;
  work: string;
  /** Add the linked worktree under test, on BRANCH. */
  add(): Promise<string>;
  /** Add it from a start point, as a review checkout does. */
  addFrom(start: string): Promise<string>;
  /** Someone else's commit lands on main, and the checkout fetches it. */
  advance(): Promise<void>;
}

type Arrange = (repo: Repo) => Promise<SweepOptions | void>;

async function git(cwd: string, ...args: string[]): Promise<void> {
  const result = await g.run(args, cwd);
  assert.deepEqual(result.code, 0, `${args.join(" ")}: ${result.stderr}`);
}

/** Sweep one repository after `arrange`, and report what is left of BRANCH. */
async function sweepAfter(arrange: Arrange, runner: GitRunner = g) {
  const dir = await makeTempDir();
  try {
    const work = await makeRepoWithMain(dir, "a");
    const wt = join(dir, "wt-feat-x");
    const options = await arrange({
      dir,
      work,
      add: () => addWorktree(work, dir, BRANCH),
      async addFrom(start) {
        await git(work, "fetch");
        await git(work, "worktree", "add", "-b", BRANCH, wt, start);
        return wt;
      },
      async advance() {
        await advanceMain(dir, "a");
        await git(work, "fetch");
      },
    });
    const [row] = await runSweep(
      runner,
      { repositories: [{ name: "a", url: "u" }] },
      pathsFor(dir),
      options ?? {},
    );
    const tree = await pathExists(wt);
    const branch = await hasRef(g, work, `refs/heads/${BRANCH}`);
    assert.deepEqual(tree, branch, "worktree and branch go together");
    return { kind: row.kind, detail: row.detail ?? "", kept: tree };
  } finally {
    await removeTempDir(dir);
  }
}

async function assertKept(arrange: Arrange, kind = "SKIP_NO_WORK") {
  const swept = await sweepAfter(arrange);
  assert.deepEqual([swept.kind, swept.kept], [kind, true], swept.detail);
}

async function assertSwept(arrange: Arrange, detail: RegExp) {
  const swept = await sweepAfter(arrange);
  assert.deepEqual(
    [swept.kind, swept.kept],
    ["SKIPPED_REMOTE", false],
    swept.detail,
  );
  assert.match(swept.detail, detail);
}

/** A pushed `topic` branch, one commit ahead of main, made in the seed repo. */
async function pushTopic({ dir }: Repo): Promise<string> {
  const seed = join(dir, "a-seed");
  await git(seed, "checkout", "-b", "topic");
  await commitFile(seed, "topic.txt");
  await git(seed, "push", join(dir, "a.git"), "topic");
  await git(seed, "checkout", "main");
  return seed;
}

const noWork: Record<string, Arrange> = {
  "is new and equals the default branch": async ({ add }) => {
    await add();
  },
  "is new and the default branch has advanced": async (repo) => {
    await repo.add();
    await repo.advance();
  },
  "only pulled the default branch": async (repo) => {
    const wt = await repo.add();
    await repo.advance();
    await git(wt, "pull", "--ff-only", "origin", "main");
  },
  "only rebased onto the default branch": async (repo) => {
    const wt = await repo.add();
    await repo.advance();
    await git(wt, "rebase", "origin/main");
  },
  "ran an interactive rebase that rewrote nothing": async (repo) => {
    await repo.advance();
    const wt = await repo.addFrom("origin/main");
    await git(wt, "-c", "sequence.editor=true", "rebase", "-i", "HEAD~1");
  },
  "abandoned its work and reset to the default branch": async ({ add }) => {
    const wt = await add();
    await commitFile(wt, "abandoned.txt");
    await git(wt, "reset", "--hard", "origin/main");
  },
  "holds only an empty commit": async ({ add }) => {
    const wt = await add();
    await git(wt, "commit", "--allow-empty", "-m", "claim");
  },
  "holds only a merge of the default branch": async (repo) => {
    const wt = await repo.add();
    await repo.advance();
    await git(wt, "merge", "--no-ff", "--no-edit", "origin/main");
  },
  "was created from a branch merged by a merge commit": async (repo) => {
    await pushTopic(repo);
    await mergeCommit(repo.dir, "a", "topic");
    await repo.addFrom("origin/topic");
  },
  "was created from a squash-merged branch": async (repo) => {
    const seed = await pushTopic(repo);
    await git(seed, "merge", "--squash", "topic");
    await git(seed, "commit", "-m", "squash");
    await git(seed, "push", join(repo.dir, "a.git"), "main");
    const wt = await repo.addFrom("origin/topic");
    // GitHub would vouch for this tip: it is the merged PR's head.
    return { gh: mergedPr(7, await sha(wt, "HEAD")) };
  },
  "was reset onto someone else's squash-merged commits": async (repo) => {
    const seed = await pushTopic(repo);
    await git(seed, "merge", "--squash", "topic");
    await git(seed, "commit", "-m", "squash");
    await git(seed, "push", join(repo.dir, "a.git"), "main");
    const wt = await repo.add();
    await git(wt, "fetch", "origin");
    await git(wt, "reset", "--hard", "origin/topic");
  },
  "reuses the name of a merged PR and has not moved": async ({ add }) => {
    const wt = await add();
    return { gh: mergedPr(7, await sha(wt, "HEAD")) };
  },
  "matches an old PR head by tree only": async (repo) => {
    const wt = await repo.add();
    await repo.advance();
    await git(wt, "pull", "--ff-only", "origin", "main");
    const args = ["commit-tree", "HEAD^{tree}", "-m", "old PR head"];
    return { gh: mergedPr(7, (await g.run(args, wt)).stdout) };
  },
  "has no reflog because logging is off": async (repo) => {
    await git(repo.work, "config", "core.logAllRefUpdates", "false");
    await repo.add();
    await repo.advance();
  },
  "merged the default branch back after its squash merge": async (repo) => {
    const wt = await repo.add();
    await commitFile(wt, "work.txt");
    await git(wt, "push", "origin", BRANCH);
    const seed = join(repo.dir, "a-seed");
    await git(seed, "fetch", join(repo.dir, "a.git"), BRANCH);
    await git(seed, "merge", "--squash", "FETCH_HEAD");
    await git(seed, "commit", "-m", "squash");
    await git(seed, "push", join(repo.dir, "a.git"), "main");
    await git(wt, "fetch", "origin");
    await git(wt, "merge", "--no-edit", "origin/main");
  },
  // Merged, but nothing local can tell it from a branch that never started.
  "was fast-forward merged and its reflog expired": async (repo) => {
    const wt = await repo.add();
    await commitFile(wt, "landed.txt");
    await git(wt, "push", "origin", "HEAD:main");
    await git(repo.work, "reflog", "expire", "--expire=all", "--all");
  },
};

for (const [name, arrange] of Object.entries(noWork)) {
  test(`a branch that ${name} is kept`, () => assertKept(arrange));
}

// Subjects as git 2.52 writes them; `true` means the entry wrote its commit.
const subjects: [boolean, string][] = [
  [true, "commit: add it"],
  [true, "commit (amend): add it"],
  [true, "commit (merge): Merge branch 'main'"],
  [true, "commit (initial): add it"],
  [true, "cherry-pick: add it"],
  [true, 'revert: Revert "add it"'],
  [true, "am: add it"],
  [true, "merge origin/main: Merge made by the 'ort' strategy."],
  [true, "pull --no-rebase: Merge made by the 'ort' strategy."],
  [true, `rebase (finish): refs/heads/x onto ${"b".repeat(40)}`],
  [true, `pull -q --rebase (finish): refs/heads/x onto ${"b".repeat(40)}`],
  [false, `rebase (finish): refs/heads/x onto ${"a".repeat(40)}`],
  [false, "cherry-pick: fast-forward"],
  [false, "merge origin/main: Fast-forward"],
  [false, "pull --ff-only: Fast-forward"],
  [false, "reset: moving to origin/main"],
  [false, "branch: Created from origin/main"],
  [false, "branch: Reset to origin/main"],
  [false, "Branch: renamed refs/heads/w to refs/heads/x"],
  [false, ""],
];

test("only operations that write a commit count as work", async () => {
  const commit = "a".repeat(40);
  for (const [expected, subject] of subjects) {
    const stdout = `${commit} ${subject}`.trim();
    const answer = { code: 0, stdout, stderr: "" };
    const runner = { run: () => Promise.resolve(answer) };
    const history = await branchHistory(runner, "", "refs/heads/x");
    assert.deepEqual(history?.wrote.has(commit), expected, subject);
  }
});

test("a failed GitHub lookup preserves the no-work verdict", async () => {
  const swept = await sweepAfter(async (repo) => {
    const wt = await repo.add();
    await repo.advance();
    await git(wt, "pull", "--ff-only", "origin", "main");
    return { gh: fakeGh({ code: 1, stderr: "gh: offline" }) };
  });
  assert.equal(swept.kind, "SKIP_NO_WORK");
  assert.match(
    swept.detail,
    /nothing shows this branch made its tip .*GitHub lookup failed: gh: offline/,
  );
  assert(swept.kept);
});

test("a branch whose reflog git cannot read is kept", async () => {
  const runner: GitRunner = {
    run: (args, cwd) =>
      args[0] === "reflog"
        ? Promise.resolve({ code: 128, stdout: "", stderr: "fatal: nope" })
        : g.run(args, cwd),
  };
  const swept = await sweepAfter(async ({ add }) => {
    await commitFile(await add(), "work.txt");
  }, runner);
  assert.deepEqual([swept.kind, swept.kept], ["SKIP_NO_WORK", true]);
});

test("a tag named like the branch cannot stand in for it", () =>
  assertKept(async ({ work, add }) => {
    await commitFile(await add(), "unmerged.txt");
    await git(work, "tag", BRANCH, "origin/main");
  }, "SKIP_NOT_MERGED"));

test("--force removes a branch with no work", async () => {
  const swept = await sweepAfter(async ({ add }) => {
    await add();
    return { force: true };
  });
  assert.deepEqual([swept.kind, swept.kept], ["SKIPPED_REMOTE", false]);
  assert.match(swept.detail, /^forced \(not moved since/);
});

test("work merged with a merge commit is swept", () =>
  assertSwept(async (repo) => {
    const wt = await repo.add();
    await commitFile(wt, "work.txt");
    await git(wt, "push", "origin", BRANCH);
    await mergeCommit(repo.dir, "a", BRANCH);
    await git(repo.work, "fetch");
  }, /^contained in origin\/main$/));

test("work rebased locally, then fast-forwarded, is swept", () =>
  assertSwept(async (repo) => {
    const wt = await repo.add();
    await commitFile(wt, "work.txt");
    await repo.advance();
    await git(wt, "rebase", "origin/main");
    await git(wt, "push", "origin", "HEAD:main");
  }, /^contained in/));

test("a branch that merged the default branch in before landing is swept", () =>
  assertSwept(async (repo) => {
    const wt = await repo.add();
    await commitFile(wt, "work.txt");
    await repo.advance();
    await git(wt, "merge", "--no-edit", "origin/main");
    await git(wt, "push", "origin", "HEAD:main");
  }, /^contained in/));

test("without a reflog, work with commits of its own is still proven", () =>
  assertSwept(async (repo) => {
    await git(repo.work, "config", "core.logAllRefUpdates", "false");
    const wt = await repo.add();
    await commitFile(wt, "a.txt");
    // The same tree under a different SHA, as a rebase merge leaves it.
    await rebaseMerge(repo.dir, "a", "a.txt\n");
    await git(repo.work, "fetch");
  }, /^trees identical/));

/** Work lands by merge commit after a commit the local branch only pulled. */
async function landWithRemoteCommit(repo: Repo): Promise<string> {
  const wt = await repo.add();
  await commitFile(wt, "work.txt");
  await git(wt, "push", "origin", BRANCH);
  const seed = join(repo.dir, "a-seed");
  await git(seed, "fetch", join(repo.dir, "a.git"), BRANCH);
  await git(seed, "checkout", "-b", "review", "FETCH_HEAD");
  await commitFile(seed, "suggestion.txt");
  await git(seed, "push", join(repo.dir, "a.git"), `HEAD:${BRANCH}`);
  await git(seed, "checkout", "main");
  await git(wt, "pull", "--ff-only", "origin", BRANCH);
  await mergeCommit(repo.dir, "a", BRANCH);
  await git(repo.work, "fetch");
  return await sha(wt, "HEAD");
}

test("a tip the branch only pulled is kept offline", () =>
  assertKept(async (repo) => {
    await landWithRemoteCommit(repo);
  }));

test("a tip the branch only pulled is swept when a merged PR had it", () =>
  assertSwept(async (repo) => {
    return { gh: mergedPr(8, await landWithRemoteCommit(repo)) };
  }, /^PR #8 merged, tip == PR head$/));
