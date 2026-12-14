import { test } from "node:test";
import assert from "node:assert/strict";
import type { GitResult, GitRunner } from "@/git.ts";
import { checkoutStatus, parseCheckoutStatus } from "@/git-status.ts";

const HEADERS = [
  "# branch.oid 0123456789012345678901234567890123456789",
  "# branch.head main",
  "# branch.upstream origin/main",
  "# branch.ab +0 -0",
].join("\n");

test("parseCheckoutStatus reads a clean tracked branch", () => {
  assert.deepEqual(parseCheckoutStatus(HEADERS), {
    branch: "main",
    upstream: "origin/main",
    aheadBehind: { ahead: 0, behind: 0 },
    dirty: false,
  });
});

test("parseCheckoutStatus treats every kind of change line as dirty", () => {
  for (const line of [
    "1 .M N... 100644 100644 100644 abc abc a.txt",
    "2 R. N... 100644 100644 100644 abc abc R100 b.txt\ta.txt",
    "u UU N... 100644 100644 100644 100644 abc abc abc a.txt",
    "? new.txt",
  ]) {
    assert.deepEqual(parseCheckoutStatus(`${HEADERS}\n${line}`).dirty, true);
  }
});

test("parseCheckoutStatus ignores headers it does not use", () => {
  assert.deepEqual(parseCheckoutStatus(`${HEADERS}\n# stash 2`).dirty, false);
});

test("parseCheckoutStatus leaves a detached HEAD without a branch", () => {
  const status = parseCheckoutStatus("# branch.head (detached)");
  assert.deepEqual(status.branch, undefined);
});

test("parseCheckoutStatus keeps an upstream whose tracking ref is gone", () => {
  const status = parseCheckoutStatus(
    "# branch.head main\n# branch.upstream origin/main",
  );
  assert.deepEqual(status.upstream, "origin/main");
  assert.deepEqual(status.aheadBehind, undefined);
});

test("parseCheckoutStatus reports no distance when git declines to count", () => {
  const status = parseCheckoutStatus("# branch.ab +? -?");
  assert.deepEqual(status.aheadBehind, undefined);
});

function recording(result: GitResult): GitRunner & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    calls,
    run(args: string[]): Promise<GitResult> {
      calls.push(args);
      return Promise.resolve(result);
    },
  };
}

test("checkoutStatus reads without taking the index lock", async () => {
  const g = recording({ code: 0, stdout: HEADERS, stderr: "" });
  await checkoutStatus(g, "/repo");
  assert.deepEqual(g.calls, [
    [
      "--no-optional-locks",
      "status",
      "--porcelain=v2",
      "--branch",
      "--ahead-behind",
      "--untracked-files=normal",
    ],
  ]);
});

test("checkoutStatus can leave untracked files out", async () => {
  const g = recording({ code: 0, stdout: HEADERS, stderr: "" });
  await checkoutStatus(g, "/repo", { ignoreUntracked: true });
  assert.deepEqual(g.calls[0].at(-1), "--untracked-files=no");
});

test("checkoutStatus carries git's message when status fails", async () => {
  const g = recording({ code: 128, stdout: "", stderr: "fatal: bad index" });
  assert.deepEqual(await checkoutStatus(g, "/repo"), {
    dirty: false,
    error: "fatal: bad index",
  });
});
