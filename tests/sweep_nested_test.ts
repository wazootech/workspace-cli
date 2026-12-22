import { test } from "node:test";
import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  readFile,
  rename,
  symlink,
  writeFile,
} from "node:fs/promises";
import process from "node:process";
import { dirname, join } from "@std/path";
import type { GitRunner } from "@/git.ts";
import { isWindows, pathExists } from "@/runtime.ts";
import { runSweep, type SweepOptions } from "@/sweep.ts";
import { nestedRepositoryHold } from "@/sweep-nested.ts";
import { makeTempDir } from "./helpers.ts";
import {
  addMergedWorktree,
  addWorktree,
  commitFile,
  configure,
  g,
  makeRepoWithMain,
  pathsFor,
  removeTempDir,
} from "./sweep_helpers.ts";

// Every worktree here is merged and clean to `git status`: `ig/` is ignored. A
// real sweep, or a forced one, would delete whatever else it holds.

interface Fixture {
  dir: string;
  work: string;
  wt: string;
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await g.run(args, cwd);
  assert.equal(result.code, 0, `${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/** A repository with one commit that exists nowhere else. */
async function unpushed(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
  await git(path, "init");
  await configure(path);
  await commitFile(path, "only-copy.txt");
}

/** Run `check` against one merged worktree that ignores `ig/`. */
async function withWorktree(check: (fixture: Fixture) => Promise<void>) {
  const dir = await makeTempDir();
  try {
    const work = await makeRepoWithMain(dir, "a");
    await writeFile(join(work, ".git", "info", "exclude"), "ig/\n");
    const wt = await addMergedWorktree(work, dir, "feat/x");
    await check({ dir, work, wt });
  } finally {
    await removeTempDir(dir);
  }
}

async function sweep(
  { dir }: Fixture,
  options: SweepOptions = {},
  runner: GitRunner = g,
) {
  const manifest = { repositories: [{ name: "a", url: "u" }] };
  const rows = await runSweep(runner, manifest, pathsFor(dir), options);
  const row = rows.find((entry) => entry.branch === "feat/x");
  return { kind: row?.kind, detail: row?.detail ?? "" };
}

const EVERY_RUN: SweepOptions[] = [{ dryRun: true }, {}, { force: true }];

async function assertHeld(fixture: Fixture, named: string, kept: string) {
  for (const options of EVERY_RUN) {
    const row = await sweep(fixture, options);
    assert.equal(row.kind, "SKIP_NESTED_REPO", row.detail);
    assert.ok(row.detail.includes(`: ${named};`), row.detail);
    assert.equal(await pathExists(join(fixture.wt, kept)), true);
  }
}

async function assertSwept(fixture: Fixture, options?: SweepOptions) {
  const row = await sweep(fixture, options);
  assert.equal(row.kind, "SKIPPED_REMOTE", row.detail);
  assert.equal(await pathExists(fixture.wt), false);
}

test("a worktree holding an ignored repository is kept, even with --force", () =>
  withWorktree(async (fixture) => {
    await unpushed(join(fixture.wt, "ig", "notes"));
    assert.equal(await git(fixture.wt, "status", "--porcelain"), "");
    await assertHeld(fixture, "ig/notes", "ig/notes/only-copy.txt");
  }));

test("a repository is found at any depth, in node_modules too", () =>
  withWorktree(async (fixture) => {
    // Past Windows' 260-character limit once joined to the temp directory.
    const parts = Array.from({ length: 12 }, (_, i) => `a-long-segment-${i}`);
    const deep = ["ig", "node_modules", ...parts].join("/");
    await mkdir(join(fixture.wt, deep, ".git"), { recursive: true });
    await assertHeld(fixture, deep, deep);
  }));

test("a checkout whose .git is a file is kept", () =>
  withWorktree(async (fixture) => {
    const other = join(fixture.dir, "other");
    await unpushed(other);
    const nested = join(fixture.wt, "ig", "linked");
    await git(other, "worktree", "add", "-b", "inner", nested);
    await assertHeld(fixture, "ig/linked", "ig/linked/only-copy.txt");
  }));

test("a bare repository is kept unless its files are tracked", () =>
  withWorktree(async (fixture) => {
    const bare = join(fixture.wt, "ig", "mirror.git");
    await git(fixture.work, "init", "--bare", bare);
    await assertHeld(fixture, "ig/mirror.git", "ig/mirror.git/HEAD");
    await rename(bare, join(fixture.dir, "moved.git"));

    const parts = ["objects", "refs"].map((name) => `[f]/x.git/${name}`);
    for (const part of parts) {
      await mkdir(join(fixture.wt, part), { recursive: true });
      await writeFile(join(fixture.wt, part, "keep"), "");
    }
    await writeFile(join(fixture.wt, "[f]/x.git/HEAD"), "ref: refs/heads/m\n");
    await commitFile(fixture.wt, "fixture.txt");
    await git(fixture.wt, "push", "origin", "HEAD:main");
    // An ignored object may be the only copy of a commit.
    const object = join(fixture.wt, "[f]/x.git/objects/ig");
    await mkdir(object);
    await writeFile(join(object, "commit"), "");
    await assertHeld(fixture, "[f]/x.git", "[f]/x.git/objects/ig/commit");
    await rename(object, join(fixture.dir, "moved-object"));
    await assertSwept(fixture);
  }));

test("several repositories are listed, and the rest counted", () =>
  withWorktree(async (fixture) => {
    for (const name of ["a", "b", "c", "d", "e"]) {
      await mkdir(join(fixture.wt, "ig", name, ".git"), { recursive: true });
    }
    const row = await sweep(fixture);
    assert.match(row.detail, /: ig\/a, ig\/b, ig\/c and 2 more;/);
  }));

test("ignored folders without a repository do not hold a worktree", () =>
  withWorktree(async (fixture) => {
    await mkdir(join(fixture.wt, "ig", "pkg", "refs"), { recursive: true });
    await writeFile(join(fixture.wt, "ig", "pkg", ".gitignore"), "");
    await assertSwept(fixture);
  }));

test("a submodule is left to git, but a repository inside one is kept", () =>
  withWorktree(async (fixture) => {
    const { dir, wt } = fixture;
    await unpushed(join(dir, "lib"));
    const add = ["submodule", "add", join(dir, "lib"), "sub"];
    await git(wt, "-c", "protocol.file.allow=always", ...add);
    await git(wt, "commit", "-m", "submodule");
    await git(wt, "push", "origin", "HEAD:main");
    const row = await sweep(fixture);
    assert.equal(row.kind, "FAILED");
    assert.match(row.detail, /submodules cannot be moved or removed/);

    const admin = await git(join(wt, "sub"), "rev-parse", "--absolute-git-dir");
    await writeFile(join(admin, "info", "exclude"), "ig/\n");
    await unpushed(join(wt, "sub", "ig", "notes"));
    await assertHeld(fixture, "sub/ig/notes", "sub/ig/notes/only-copy.txt");
    await rename(join(wt, "sub", "ig"), join(dir, "moved"));
    await assertSwept(fixture, { force: true });
  }));

test("a link out of the worktree never costs what it points to", () =>
  withWorktree(async (fixture) => {
    const outside = join(fixture.dir, "outside");
    await unpushed(outside);
    const ignored = join(fixture.wt, "ig");
    await mkdir(join(ignored, "real"), { recursive: true });
    await symlink(join(ignored, "real"), join(ignored, "inner"), "junction");
    await symlink(join(ignored, "gone"), join(ignored, "broken"), "junction");
    const link = join(ignored, "notes");
    await symlink(outside, link, "junction");
    // A relative link is never a junction. Windows may not allow making one.
    const relative = symlink("../../outside", join(ignored, "rel"), "dir");
    await relative.catch(() => assert.ok(isWindows()));
    if (isWindows()) {
      // Git for Windows would empty `outside` through the junction.
      for (const options of EVERY_RUN) {
        const row = await sweep(fixture, options);
        assert.equal(row.kind, "SKIP_OUTSIDE_LINK", row.detail);
        assert.match(row.detail, /: ig\/notes;/);
      }
    } else {
      await assertSwept(fixture);
    }
    const copy = await readFile(join(outside, "only-copy.txt"), "utf8");
    assert.equal(copy, "only-copy.txt\n");
  }));

test(
  "a junction that leaves through another link holds the worktree",
  { skip: !isWindows() },
  (t) =>
    withWorktree(async ({ dir, wt }) => {
      await mkdir(join(dir, "outside", "sub"), { recursive: true });
      await mkdir(join(wt, "ig"));
      try {
        await symlink("../../outside", join(wt, "ig", "rel"), "dir");
      } catch {
        return t.skip("Windows does not let this user make symbolic links");
      }
      const through = join(wt, "ig", "rel", "sub");
      await symlink(through, join(wt, "ig", "chain"), "junction");
      const hold = await nestedRepositoryHold(g, wt);
      assert.equal(hold?.kind, "SKIP_OUTSIDE_LINK");
      assert.match(hold.detail, /: ig\/chain;/);
    }),
);

test("a folder that cannot be read holds the worktree", async () => {
  const gone = join(dirname(import.meta.dirname ?? "."), "no-such-directory");
  const hold = await nestedRepositoryHold(g, gone);
  assert.equal(hold?.kind, "SKIP_UNREADABLE");
  assert.match(hold.detail, /cannot tell whether it holds another repository/);
});

test(
  "a folder without read permission holds a forced sweep",
  // Windows has no such mode, and root reads everything.
  { skip: isWindows() || process.getuid?.() === 0 },
  () =>
    withWorktree(async (fixture) => {
      const closed = join(fixture.wt, "ig", "closed");
      await unpushed(join(closed, "notes"));
      await chmod(closed, 0o000);
      const row = await sweep(fixture, { force: true });
      await chmod(closed, 0o755);
      assert.equal(row.kind, "SKIP_UNREADABLE", row.detail);
      assert.equal(await pathExists(join(closed, "notes", ".git")), true);
    }),
);

test("an unmerged worktree is not searched", () =>
  withWorktree(async (fixture) => {
    const other = await addWorktree(fixture.work, fixture.dir, "feat/y");
    await commitFile(other, "unmerged.txt");
    await mkdir(join(other, "ig", "notes", ".git"), { recursive: true });
    const manifest = { repositories: [{ name: "a", url: "u" }] };
    const rows = await runSweep(g, manifest, pathsFor(fixture.dir));
    const row = rows.find((entry) => entry.branch === "feat/y");
    assert.equal(row?.kind, "SKIP_NOT_MERGED");
  }));
