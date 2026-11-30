import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "@std/path";
import { type GitRunner, hasRef } from "@/git.ts";
import { pathExists } from "@/runtime.ts";
import { runSweep, type SweepOptions } from "@/sweep.ts";
import { makeTempDir } from "./helpers.ts";
import {
  commitOn,
  during,
  failing,
  git,
  type Moment,
} from "./sweep_delete_helpers.ts";
import {
  addMergedWorktree,
  commitFile,
  configure,
  g,
  makeRepoWithMain,
  pathsFor,
  removeTempDir,
  sha,
} from "./sweep_helpers.ts";

// A local branch is deleted only while it still points at the commit that was
// judged, and only when nothing else is using it.

interface Fixture {
  dir: string;
  work: string;
  wt: string;
  /** Where the branch stood before anything else happened. */
  tip: string;
}

interface Sweep extends SweepOptions {
  arrange?: (fixture: Fixture) => Promise<unknown>;
  runner?: (fixture: Fixture) => GitRunner;
}

/** Sweep one merged worktree on `feat/x`, and report what survived. */
async function sweep({ arrange, runner, ...options }: Sweep) {
  const dir = await makeTempDir();
  try {
    const work = await makeRepoWithMain(dir, "a");
    const wt = await addMergedWorktree(work, dir, "feat/x");
    const fixture = { dir, work, wt, tip: await sha(wt, "HEAD") };
    await arrange?.(fixture);
    const rows = await runSweep(
      runner?.(fixture) ?? g,
      { repositories: [{ name: "a", url: "u" }] },
      pathsFor(dir),
      options,
    );
    const exists = await hasRef(g, work, "refs/heads/feat/x");
    return {
      rows,
      row: [rows[0].kind, rows[0].detail ?? ""] as const,
      tip: fixture.tip,
      branch: exists ? await sha(work, "refs/heads/feat/x") : undefined,
      worktree: await pathExists(wt),
      config: await g.run(["config", "--get-regexp", "^branch\\.feat"], work),
    };
  } finally {
    await removeTempDir(dir);
  }
}

/** Do `act` once, around the sweep's first call starting with `at`. */
const at =
  (
    call: string,
    when: Moment["when"],
    act: (fixture: Fixture) => Promise<unknown>,
  ) =>
  (fixture: Fixture) =>
    during({ at: call, when, act: () => act(fixture) });

const commitLate = ({ wt }: Fixture) => commitFile(wt, "late.txt");

/** Move the branch once its worktree is gone. */
const moveBranch = async ({ work }: Fixture) => {
  const late = await commitOn(work, "refs/heads/feat/x");
  await git(work, "update-ref", "refs/heads/feat/x", late);
};

for (const force of [false, true]) {
  const flag = force ? " (--force)" : "";

  test(`a commit made while the branch is judged is kept${flag}`, async () => {
    const swept = await sweep({
      force,
      runner: at("reflog show", "before", commitLate),
    });
    assert.deepEqual(swept.row[0], "SKIP_MOVED");
    assert.match(swept.row[1], /moved from .* nothing was removed/);
    assert.deepEqual(swept.worktree, true);
    assert.notDeepEqual(swept.branch, swept.tip);
  });

  test(`a commit made just before the removal is kept${flag}`, async () => {
    const swept = await sweep({
      force,
      runner: at("worktree remove", "before", commitLate),
    });
    assert.deepEqual(swept.row[0], "FAILED");
    assert.match(swept.row[1], /branch feat\/x is kept: .*expected/);
    assert.ok(swept.branch);
    assert.notDeepEqual(swept.branch, swept.tip);
  });

  test(`a branch moved after the removal is kept${flag}`, async () => {
    const swept = await sweep({
      force,
      runner: at("worktree remove", "after", moveBranch),
    });
    assert.deepEqual(swept.row[0], "FAILED");
    assert.match(swept.row[1], /^worktree removed; branch feat\/x is kept/);
    assert.ok(swept.branch);
    assert.notDeepEqual(swept.branch, swept.tip);
  });
}

test("a worktree that detached during the sweep is kept", async () => {
  const swept = await sweep({
    runner: at("reflog show", "before", async (fixture) => {
      await git(fixture.wt, "checkout", "--detach");
      await commitLate(fixture);
    }),
  });
  assert.deepEqual(swept.row[0], "SKIP_MOVED");
  assert.match(swept.row[1], /no longer has feat\/x checked out/);
  assert.deepEqual(swept.worktree, true);
});

test("a worktree that cannot be listed again is kept", async () => {
  let listings = 0;
  const swept = await sweep({
    runner: () => ({
      run: (args: string[], cwd?: string) =>
        args[1] === "list" && ++listings > 1
          ? Promise.resolve({ code: 128, stdout: "", stderr: "fatal: nope" })
          : g.run(args, cwd),
    }),
  });
  assert.deepEqual(swept.row, [
    "SKIP_MOVED",
    "cannot read the worktree again; nothing was removed",
  ]);
  assert.deepEqual(swept.worktree, true);
});

/** Another worktree, on the branch the sweep is about to delete. */
async function other({ dir, work }: Fixture, ...args: string[]) {
  const path = join(dir, "other");
  await git(work, "worktree", "add", path, ...args);
  await configure(path);
  return path;
}

const USERS: [string, RegExp, (fixture: Fixture) => Promise<unknown>][] = [
  [
    "checked out in the main checkout",
    /it is checked out at/,
    ({ work }) => git(work, "switch", "feat/x"),
  ],
  [
    "checked out in another worktree",
    /it is checked out at/,
    (fixture) => other(fixture, "feat/x"),
  ],
  [
    "being rebased",
    /unfinished rebase or bisect .*head-name/,
    async (fixture) => {
      const path = await other(fixture, "feat/x");
      await g.run(["rebase", "-f", "--exec", "false", "HEAD~1"], path);
    },
  ],
  [
    "stacked in a rebase that updates refs",
    /unfinished rebase or bisect .*update-refs/,
    async (fixture) => {
      const path = await other(fixture, "-b", "top", "feat/x");
      await commitFile(path, "top.txt");
      const args = ["rebase", "-f", "--update-refs", "--exec", "false"];
      await g.run([...args, "HEAD~2"], path);
    },
  ],
  [
    "being bisected",
    /unfinished rebase or bisect .*BISECT_START/,
    async (fixture) => {
      const path = await other(fixture, "feat/x");
      await git(path, "bisect", "start");
      await git(path, "checkout", "--detach");
    },
  ],
];

for (const [state, reason, use] of USERS) {
  test(`a branch ${state} is not deleted`, async () => {
    const swept = await sweep({
      runner: at("worktree remove", "after", use),
    });
    assert.deepEqual(swept.row[0], "FAILED");
    assert.match(swept.row[1], reason);
    assert.deepEqual(swept.branch, swept.tip);
  });
}

test("a branch whose use cannot be established is kept", async () => {
  const swept = await sweep({
    runner: () => failing("rev-parse --git-common-dir", "fatal: nope"),
  });
  assert.deepEqual(swept.row, [
    "FAILED",
    "worktree removed; branch feat/x is kept: cannot tell whether it is in use: fatal: nope",
  ]);
  assert.deepEqual(swept.branch, swept.tip);
});

test("--force never deletes a branch it saw no commit on", async () => {
  const swept = await sweep({
    force: true,
    arrange: async ({ work, wt }) => {
      // Swap the merged worktree for one on a branch with no commit yet.
      await git(work, "worktree", "remove", wt);
      await git(work, "branch", "-D", "feat/x");
      await git(work, "worktree", "add", "--orphan", "-b", "feat/x", wt);
    },
    // The branch appears once the worktree is gone.
    runner: at("worktree remove", "after", ({ work }) =>
      git(work, "branch", "feat/x", "main"),
    ),
  });
  assert.deepEqual(swept.row[0], "FAILED");
  assert.match(swept.row[1], /saw no commit/);
  assert.ok(swept.branch);
});

/** Settings for the swept branch, and for one whose name extends it. */
async function configureBranches({ work }: Fixture) {
  for (const key of [
    "feat/x.remote",
    "feat/x.description",
    "feat/x.y.remote",
  ]) {
    await git(work, "config", `branch.${key}`, "origin");
  }
}

test("deleting a branch drops its configuration and no other", async () => {
  const swept = await sweep({ arrange: configureBranches });
  assert.deepEqual(swept.row[0], "SKIPPED_REMOTE");
  assert.deepEqual(swept.branch, undefined);
  assert.deepEqual(swept.config.stdout, "branch.feat/x.y.remote origin");
});

test("configuration that cannot be removed is reported", async () => {
  const swept = await sweep({
    arrange: configureBranches,
    runner: () => failing("config --remove-section", "error: locked"),
  });
  assert.deepEqual(swept.row, [
    "FAILED",
    "worktree removed; branch feat/x is deleted, but its configuration remains: error: locked",
  ]);
  assert.deepEqual(swept.branch, undefined);
});
