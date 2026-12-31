import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "@std/path";
import type { GitResult, GitRunner } from "@/git.ts";
import { hasErrors, repoStatus } from "@/status.ts";
import { runUpdate } from "@/update.ts";
import { makeTempDir } from "./helpers.ts";
import {
  g,
  makeRepoWithMain,
  pathsFor,
  rebaseMerge,
  removeTempDir,
} from "./sweep_helpers.ts";

// `repoStatus` against real git: what an ordinary checkout costs, and that the
// unusual setups still report exactly what they did when asked step by step.

function counting(): GitRunner & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    run(args: string[], cwd?: string): Promise<GitResult> {
      calls.push(args);
      return g.run(args, cwd);
    },
  };
}

/** Clone a repo, let `arrange` disturb it, then read its status. */
async function statusAfter(
  arrange: (work: string, dir: string) => Promise<unknown>,
) {
  const dir = await makeTempDir();
  try {
    const work = await makeRepoWithMain(dir, "a");
    await arrange(work, dir);
    const runner = counting();
    const row = await repoStatus(runner, { name: "a", url: "u" }, work);
    return { row, calls: runner.calls };
  } finally {
    await removeTempDir(dir);
  }
}

const corruptIndex = (work: string) =>
  writeFile(join(work, ".git", "index"), "not an index");

test("an ordinary checkout is read with one git process", async () => {
  const { row, calls } = await statusAfter(async () => {});
  assert.deepEqual(row.state, "CLEAN");
  assert.deepEqual(row.upstream, "origin/main");
  assert.deepEqual(
    calls.map((args) => args.find((arg) => !arg.startsWith("-"))),
    ["status"],
  );
});

test("a checkout behind its upstream still needs only one", async () => {
  const { row, calls } = await statusAfter(async (work, dir) => {
    await rebaseMerge(dir, "a", "two\n");
    await g.run(["fetch"], work);
  });
  assert.deepEqual(row.state, "DIVERGED");
  assert.deepEqual(row.detail, "0 ahead, 1 behind");
  assert.deepEqual([row.ahead, row.behind], [0, 1]);
  assert.deepEqual(calls.length, 1);
});

test("a local upstream is not mistaken for a tracking ref", async () => {
  const { row } = await statusAfter(async (work) => {
    await g.run(["branch", "other"], work);
    await g.run(["branch", "--set-upstream-to=other", "main"], work);
  });
  assert.deepEqual(row.state, "UNKNOWN");
  assert.deepEqual(row.detail, "missing tracking ref");
  assert.deepEqual(row.upstream, "./other");
});

test("a deleted tracking ref reports it missing", async () => {
  const { row } = await statusAfter((work) =>
    g.run(["update-ref", "-d", "refs/remotes/origin/main"], work),
  );
  assert.deepEqual(row.detail, "missing tracking ref");
  assert.deepEqual(row.upstream, "origin/main");
});

test("a branch without an upstream says so", async () => {
  const { row } = await statusAfter((work) =>
    g.run(["branch", "--unset-upstream"], work),
  );
  assert.deepEqual(row.detail, "no upstream configured");
});

test("a failed git status is an error, never CLEAN", async () => {
  const { row } = await statusAfter(corruptIndex);
  assert.deepEqual(row.state, "ERROR");
  assert.match(row.detail ?? "", /index/);
  assert.deepEqual(hasErrors([row]), true);
});

test("update does not fetch a checkout git status cannot read", async () => {
  const dir = await makeTempDir();
  try {
    await corruptIndex(await makeRepoWithMain(dir, "a"));
    const runner = counting();
    const [action] = await runUpdate(
      runner,
      { repositories: [{ name: "a", url: "u" }] },
      pathsFor(dir),
      { includeRoot: false },
    );
    assert.deepEqual(action.kind, "INVALID");
    assert.deepEqual(
      runner.calls.filter((args) => args[0] === "fetch"),
      [],
    );
  } finally {
    await removeTempDir(dir);
  }
});

test("check and update detect untracked files hidden by git config", async () => {
  const dir = await makeTempDir();
  try {
    const work = await makeRepoWithMain(dir, "a");
    const config = await g.run(
      ["config", "status.showUntrackedFiles", "no"],
      work,
    );
    assert.equal(config.code, 0);
    await writeFile(join(work, "new.txt"), "draft\n");

    const repo = { name: "a", url: "u" };
    const row = await repoStatus(g, repo, work);
    assert.equal(row.state, "DIRTY");
    assert.equal(hasErrors([row]), true);

    const runner = counting();
    const [action] = await runUpdate(
      runner,
      { repositories: [repo] },
      pathsFor(dir),
    );
    assert.equal(action.kind, "SKIP_DIRTY");
    assert.equal(
      runner.calls.some((args) => args.includes("fetch")),
      false,
    );
  } finally {
    await removeTempDir(dir);
  }
});

test("local inspection skips tracking and respects ignoreUntracked", async (t) => {
  const dir = await makeTempDir();
  t.after(() => removeTempDir(dir));
  const work = await makeRepoWithMain(dir, "a");
  await writeFile(join(work, "draft"), "untracked");
  const runner = counting();
  const row = await repoStatus(runner, { name: "a", url: "u" }, work, {
    local: true,
    ignoreUntracked: true,
  });
  assert.equal(row.state, "CLEAN");
  assert.equal(row.upstream, undefined);
  assert.deepEqual(
    runner.calls.map((args) => args.find((arg) => !arg.startsWith("-"))),
    ["status"],
  );
});
