import { test } from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "@std/path";
import type { GitResult, GitRunner } from "@/git.ts";
import { pathExists } from "@/runtime.ts";
import { runSweep, type SweepOptions } from "@/sweep.ts";
import { makeTempDir } from "./helpers.ts";
import {
  addMergedWorktree,
  g,
  makeRepoWithMain,
  pathsFor,
  removeTempDir,
} from "./sweep_helpers.ts";

// `sweep` deletes only on positive evidence. Each worktree here sits on a branch
// whose merge is provable, so the gates are all that can keep it.

interface Fixture {
  work: string;
  wt: string;
}

/** Sweep one merged worktree, `keep.txt` and all, after `arrange` disturbs it. */
async function sweepAfter(
  arrange: (fixture: Fixture) => Promise<unknown>,
  options: SweepOptions & { runner?: GitRunner } = {},
) {
  const dir = await makeTempDir();
  try {
    const work = await makeRepoWithMain(dir, "a");
    const wt = await addMergedWorktree(work, dir, "feat/x");
    await arrange({ work, wt });
    const rows = await runSweep(
      options.runner ?? g,
      { repositories: [{ name: "a", url: "u" }] },
      pathsFor(dir),
      options,
    );
    return {
      rows,
      kept: await pathExists(wt),
      keptFile: await pathExists(join(wt, "keep.txt")),
    };
  } finally {
    await removeTempDir(dir);
  }
}

const addFile = ({ wt }: Fixture) =>
  writeFile(join(wt, "keep.txt"), "the only copy\n");

async function adminDir(wt: string): Promise<string> {
  const pointer = await readFile(join(wt, ".git"), "utf8");
  return pointer.replace("gitdir:", "").trim();
}

/** Real git, except for the commands `answer` takes over. */
function scripted(
  answer: (args: string[], cwd: string) => Promise<GitResult | undefined>,
): GitRunner {
  return {
    async run(args: string[], cwd = ""): Promise<GitResult> {
      return (await answer(args, cwd)) ?? (await g.run(args, cwd));
    },
  };
}

const failed = (stderr: string) => ({ code: 128, stdout: "", stderr });

test("a worktree git status cannot read is kept", async () => {
  const swept = await sweepAfter(async (fixture) => {
    await addFile(fixture);
    await writeFile(join(await adminDir(fixture.wt), "index"), "garbage");
  });
  assert.deepEqual(swept.rows[0].kind, "SKIP_UNREADABLE");
  assert.match(swept.rows[0].detail ?? "", /index/);
  assert.deepEqual(swept.keptFile, true);
});

test("a missing .git file cannot borrow the enclosing repository's clean status", async () => {
  for (const options of [{ dryRun: true }, {}, { force: true }]) {
    const swept = await sweepAfter(async (fixture) => {
      const root = dirname(fixture.wt);
      assert.equal((await g.run(["init"], root)).code, 0);
      await writeFile(join(root, ".gitignore"), "*\n");
      await addFile(fixture);
      await rm(join(fixture.wt, ".git"));
      const status = await g.run(["status", "--porcelain"], fixture.wt);
      assert.deepEqual([status.code, status.stdout], [0, ""]);
    }, options);
    const row = swept.rows.find((entry) => entry.branch === "feat/x");
    assert.equal(row?.kind, "SKIP_UNREADABLE");
    assert.match(row.detail ?? "", /\.git/);
    assert.equal(swept.keptFile, true);
  }
});

test("a worktree with a broken .git file is kept", async () => {
  const swept = await sweepAfter(async (fixture) => {
    await addFile(fixture);
    await writeFile(join(fixture.wt, ".git"), "gitdir: nowhere\n");
  });
  assert.deepEqual(swept.rows[0].kind, "SKIP_UNREADABLE");
  assert.deepEqual(swept.keptFile, true);
});

test("a directory git could not open counts as unreadable", async () => {
  const warning =
    "warning: could not open directory 'deep/': Filename too long";
  const runner = scripted((args) =>
    Promise.resolve(
      args[0] === "status"
        ? { code: 0, stdout: "", stderr: warning }
        : undefined,
    ),
  );
  const swept = await sweepAfter(addFile, { runner });
  assert.deepEqual(swept.rows[0].kind, "SKIP_UNREADABLE");
  assert.deepEqual(swept.keptFile, true);
});

test("configuration cannot hide an untracked file", async () => {
  const swept = await sweepAfter(async (fixture) => {
    await g.run(["config", "status.showUntrackedFiles", "no"], fixture.work);
    await addFile(fixture);
  });
  assert.deepEqual(swept.rows[0].kind, "SKIP_DIRTY");
  assert.deepEqual(swept.keptFile, true);
});

test("a locked worktree is kept, even with --force", async () => {
  for (const force of [false, true]) {
    const swept = await sweepAfter(
      ({ work, wt }) => g.run(["worktree", "lock", wt], work),
      { force },
    );
    assert.deepEqual(swept.rows[0].kind, "SKIP_LOCKED");
    assert.deepEqual(swept.kept, true);
  }
});

test("a missing worktree directory is reported, not a crash", async () => {
  const swept = await sweepAfter(({ wt }) => rm(wt, { recursive: true }));
  assert.deepEqual(swept.rows[0].kind, "SKIP_UNREADABLE");
  assert.match(swept.rows[0].detail ?? "", /missing/);
});

test("--force removes a dirty worktree", async () => {
  const swept = await sweepAfter(addFile, { force: true });
  assert.deepEqual(swept.rows[0].kind, "SKIPPED_REMOTE");
  assert.deepEqual(swept.kept, false);
});

test("removal keeps a late untracked file even when status hides it", async () => {
  const runner = scripted(async (args) => {
    if (args.includes("remove")) {
      await writeFile(join(args.at(-1)!, "keep.txt"), "just written\n");
    }
    return undefined;
  });
  const swept = await sweepAfter(
    async ({ work }) => {
      const result = await g.run(
        ["config", "status.showUntrackedFiles", "no"],
        work,
      );
      assert.equal(result.code, 0);
    },
    { runner },
  );
  assert.equal(swept.keptFile, true);
  assert.equal(swept.rows[0].kind, "FAILED");
});

test("a removal git refuses leaves the directory alone", async () => {
  // A file that appears after the gate passed: git itself refuses to remove.
  const runner = scripted(async (args) => {
    if (!args.includes("remove")) return undefined;
    await writeFile(join(args.at(-1) ?? "", "keep.txt"), "just written\n");
    return failed("fatal: contains modified or untracked files");
  });
  const swept = await sweepAfter(() => Promise.resolve(), { runner });
  assert.deepEqual(swept.rows[0].kind, "FAILED");
  assert.match(swept.rows[0].detail ?? "", /modified or untracked/);
  assert.deepEqual(swept.keptFile, true);
});

test("an unreadable worktree list keeps the directory", async () => {
  let removing = false;
  const runner = scripted((args) => {
    removing ||= args.includes("remove");
    return Promise.resolve(removing ? failed("fatal: nope") : undefined);
  });
  const swept = await sweepAfter(() => Promise.resolve(), { runner });
  assert.deepEqual(swept.rows[0].kind, "FAILED");
  assert.deepEqual(swept.kept, true);
});

test("a half-finished removal is purged", async () => {
  // What Windows' "Filename too long" leaves: registration gone, tree present.
  const runner = scripted(async (args, cwd) => {
    if (!args.includes("remove")) return undefined;
    const admin = join(cwd, ".git", "worktrees");
    for (const name of await readdir(admin)) {
      await rm(join(admin, name), { recursive: true });
    }
    return failed("error: failed to delete: Filename too long");
  });
  const swept = await sweepAfter(() => Promise.resolve(), { runner });
  assert.deepEqual(swept.rows[0].kind, "SKIPPED_REMOTE");
  assert.deepEqual(swept.kept, false);
});
