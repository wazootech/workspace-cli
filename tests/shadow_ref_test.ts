import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "@std/path";
import { defaultBranch, type GitRunner } from "@/git.ts";
import { repoStatus } from "@/status.ts";
import { runUpdate } from "@/update.ts";
import { makeTempDir } from "./helpers.ts";
import { git } from "./origin_head_helpers.ts";
import {
  advanceMain,
  commitFile,
  g,
  makeRepoWithMain,
  pathsFor,
  removeTempDir,
  sha,
} from "./sweep_helpers.ts";

// A local branch or tag called `origin/<default>` never stands in for the
// remote-tracking ref, and the default branch keeps its bare name beside one.

const manifest = { repositories: [{ name: "a", url: "u" }] };
const only = { includeRoot: false };

async function inClone(body: (work: string, dir: string) => Promise<unknown>) {
  const dir = await makeTempDir();
  try {
    await body(await makeRepoWithMain(dir, "a"), dir);
  } finally {
    await removeTempDir(dir);
  }
}

/** A ref called `origin/main` holding a commit that was never pushed. */
async function shadow(work: string, kind: "branch" | "tag"): Promise<void> {
  await git(work, "switch", "-c", "parked");
  await commitFile(work, "never-pushed.txt");
  await git(work, kind, "origin/main", "HEAD");
  await git(work, "switch", "main");
}

const unsetOriginHead = (work: string) =>
  git(work, "remote", "set-head", "origin", "-d");

for (const kind of ["branch", "tag"] as const) {
  for (const originHead of ["set", "unset"]) {
    const name = `a ${kind} named origin/main, origin/HEAD ${originHead}`;

    test(`update fast-forwards to the remote beside ${name}`, () =>
      inClone(async (work, dir) => {
        await shadow(work, kind);
        if (originHead === "unset") await unsetOriginHead(work);
        await advanceMain(dir, "a");

        const rows = await runUpdate(g, manifest, pathsFor(dir), only);

        assert.deepEqual(rows, [
          { kind: "FAST_FORWARD", name: "a", commits: 1 },
        ]);
        assert.equal(
          await sha(work, "refs/heads/main"),
          await sha(join(dir, "a.git"), "refs/heads/main"),
        );
      }));

    test(`check reads the default branch as clean beside ${name}`, () =>
      inClone(async (work) => {
        await shadow(work, kind);
        if (originHead === "unset") await unsetOriginHead(work);

        const row = await repoStatus(g, manifest.repositories[0], work);

        assert.deepEqual(
          [row.state, row.branch, row.defaultBranch, row.upstream],
          ["CLEAN", "main", "main", "origin/main"],
        );
      }));
  }
}

test("a dry run names the upstream as before", () =>
  inClone(async (work, dir) => {
    await shadow(work, "branch");
    const options = { ...only, dryRun: true };
    const rows = await runUpdate(g, manifest, pathsFor(dir), options);
    assert.deepEqual(rows, [
      { kind: "WOULD_FAST_FORWARD", name: "a", detail: "origin/main" },
    ]);
  }));

test("the name stays bare however far git lengthens it", () =>
  inClone(async (work) => {
    await git(work, "branch", "origin/main");
    await git(work, "branch", "remotes/origin/main");
    assert.equal(await defaultBranch(g, work), "main");
  }));

test("a default branch whose own name starts that way is kept", () =>
  inClone(async (work) => {
    const ref = "refs/remotes/origin/remotes/origin/x";
    await git(work, "update-ref", ref, "HEAD");
    await git(work, "symbolic-ref", "refs/remotes/origin/HEAD", ref);
    assert.equal(await defaultBranch(g, work), "remotes/origin/x");
  }));

test("a distance status does not give is counted from the full ref", () =>
  inClone(async (work, dir) => {
    await shadow(work, "branch");
    // Two commits on the remote, so the shadowing branch's one stands out.
    await advanceMain(dir, "a");
    await advanceMain(dir, "a");
    await git(work, "fetch");
    // Fails the second `status`, the one asked only for the distance.
    const silent: GitRunner = {
      run: (args, cwd) =>
        args[0] === "status"
          ? Promise.resolve({ code: 1, stdout: "", stderr: "" })
          : g.run(args, cwd),
    };
    const row = await repoStatus(silent, manifest.repositories[0], work);
    assert.deepEqual(
      [row.state, row.detail],
      ["DIVERGED", "0 ahead, 2 behind"],
    );
  }));

/** `main` configured to track another remote, one commit past `origin/main`. */
async function trackFork(work: string, dir: string): Promise<void> {
  const fork = join(dir, "fork.git");
  await git(dir, "clone", "--bare", join(dir, "a.git"), fork);
  const seed = join(dir, "a-seed");
  await commitFile(seed, "fork-only.txt");
  await git(seed, "push", fork, "main");
  await git(work, "remote", "add", "fork", fork);
  await git(work, "fetch", "fork");
  await git(work, "branch", "--set-upstream-to=fork/main", "main");
}

test("update reports no fast-forward it did not make", () =>
  inClone(async (work, dir) => {
    await trackFork(work, dir);
    const before = await sha(work, "HEAD");

    const rows = await runUpdate(g, manifest, pathsFor(dir), only);

    assert.deepEqual(rows, [
      { kind: "CURRENT", name: "a", detail: "origin/main" },
    ]);
    assert.equal(await sha(work, "HEAD"), before);
  }));

test("update counts from origin when the upstream is elsewhere", () =>
  inClone(async (work, dir) => {
    await trackFork(work, dir);
    await git(work, "merge", "--ff-only", "refs/remotes/fork/main");
    const rows = await runUpdate(g, manifest, pathsFor(dir), only);
    assert.deepEqual(rows, [
      { kind: "SKIP_AHEAD", name: "a", detail: "1 ahead, 0 behind" },
    ]);
  }));

test("check rejects a local upstream named origin/main", () =>
  inClone(async (work, dir) => {
    await git(work, "branch", "origin/main");
    await git(work, "config", "branch.main.remote", ".");
    await git(work, "config", "branch.main.merge", "refs/heads/origin/main");
    await advanceMain(dir, "a");
    await git(work, "fetch", "origin");
    const row = await repoStatus(g, manifest.repositories[0], work);
    assert.deepEqual([row.state, row.upstream], ["UNKNOWN", "./origin/main"]);
  }));

test("update fetches origin even when main tracks a fork", () =>
  inClone(async (work, dir) => {
    await trackFork(work, dir);
    const seed = join(dir, "a-seed");
    await git(seed, "push", join(dir, "a.git"), "main");
    const rows = await runUpdate(g, manifest, pathsFor(dir), only);
    assert.deepEqual(rows, [{ kind: "FAST_FORWARD", name: "a", commits: 1 }]);
    assert.equal(await sha(work, "HEAD"), await sha(seed, "HEAD"));
  }));
