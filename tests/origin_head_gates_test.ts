import { test } from "node:test";
import assert from "node:assert/strict";
import process from "node:process";
import { join } from "@std/path";
import { type Arrange, git, inspectAfter, put } from "./origin_head_helpers.ts";
import { g, makeRepoWithMain } from "./sweep_helpers.ts";

// What the ref files cannot show: whether git accepts the repository at all, and
// whether the environment sends it somewhere else.

const REFUSED: [string, Arrange][] = [
  ["a corrupt index", (w) => put(w, "index", "not an index")],
  [
    "an unknown repository format",
    (w) => git(w, "config", "core.repositoryformatversion", "99"),
  ],
  ["a broken config", (w) => put(w, "config", "[broken\n")],
];

for (const [name, arrange] of REFUSED) {
  test(`a failed status sends the question to git: ${name}`, async () => {
    const { calls, found, fromGit, onDisk } = await inspectAfter(arrange);
    // The files look fine, so only the status failure can stop them counting.
    assert.equal(onDisk, "main");
    assert.equal(found, fromGit);
    assert.ok(calls.includes("symbolic-ref"), calls.join());
  });
}

for (const variable of ["GIT_DIR", "GIT_COMMON_DIR"]) {
  test(`git is asked when ${variable} is set`, async () => {
    const before = process.env[variable];
    try {
      const { calls, found, fromGit, onDisk } = await inspectAfter(
        async (_work, dir) => {
          const other = await makeRepoWithMain(dir, "other");
          const elsewhere = "refs/remotes/origin/elsewhere";
          await git(
            other,
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            elsewhere,
          );
          process.env[variable] = join(other, ".git");
        },
      );
      assert.equal(onDisk, undefined);
      assert.equal(found, fromGit);
      assert.ok(calls.includes("symbolic-ref"), calls.join());
    } finally {
      if (before === undefined) delete process.env[variable];
      else process.env[variable] = before;
    }
  });
}

test("a reftable checkout is answered by git", async (t) => {
  const probe = await g.run(["init", "-h"]);
  if (!`${probe.stdout}${probe.stderr}`.includes("--ref-format")) {
    return t.skip("git without reftable");
  }
  const seen = await inspectAfter(async (_work, dir) => {
    const clone = join(dir, "reftable");
    const origin = join(dir, "a.git");
    await git(dir, "clone", "--ref-format=reftable", origin, clone);
    return clone;
  });
  assert.equal(seen.onDisk, undefined);
  assert.deepEqual([seen.found, seen.fromGit], ["main", "main"]);
  assert.ok(seen.calls.includes("symbolic-ref"), seen.calls.join());
});

test("a branch differing only in case is answered as git answers", async () => {
  // Ambiguous on a case-insensitive filesystem, not on a case-sensitive one.
  const seen = await inspectAfter((w) => git(w, "branch", "Origin/Main"));
  assert.equal(seen.found, seen.fromGit);
});
