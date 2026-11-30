import { test } from "node:test";
import assert from "node:assert/strict";
import { directGitPath, isLocalRead, localReadRunner } from "@/git-binary.ts";
import type { GitHost } from "@/git-binary.ts";
import { SystemGit } from "@/git.ts";
import { isWindows, pathExists, runProcess } from "@/runtime.ts";

const EXEC_PATH = "C:/Program Files/Git/mingw64/libexec/git-core";
const DIRECT = "C:\\Program Files\\Git\\mingw64\\bin\\git.exe";

test("directGitPath finds the executable in each Git for Windows build", () => {
  assert.deepEqual(directGitPath(EXEC_PATH), DIRECT);
  assert.deepEqual(
    directGitPath("D:\\tools\\git\\clangarm64\\libexec\\git-core"),
    "D:\\tools\\git\\clangarm64\\bin\\git.exe",
  );
});

test("directGitPath leaves every other git alone", () => {
  for (const execPath of [
    "/usr/lib/git-core",
    "/mingw64/libexec/git-core",
    "C:/cygwin64/usr/libexec/git-core",
    "",
  ]) {
    assert.deepEqual(directGitPath(execPath), undefined, execPath);
  }
});

test("isLocalRead covers the engine's local queries", () => {
  for (const command of [
    "--no-optional-locks status --porcelain=v2 --branch",
    "status --porcelain",
    "symbolic-ref --short refs/remotes/origin/HEAD",
    "rev-parse --verify --quiet main^{tree}",
    "rev-list --count origin/main..topic",
    "show-ref --verify --quiet refs/remotes/origin/main",
    "config --get branch.main.remote",
    "worktree list --porcelain",
    "diff --quiet origin/main topic",
    "reflog show --format=%H refs/heads/topic --",
  ]) {
    assert.deepEqual(isLocalRead(command.split(" ")), true, command);
  }
});

test("isLocalRead excludes the network and anything that writes", () => {
  for (const command of [
    "fetch --prune",
    "merge --ff-only origin/main",
    "clone url dir",
    "ls-remote --exit-code url",
    "push origin --delete topic",
    "branch -D topic",
    "worktree remove path",
    "worktree prune",
    "reflog expire --all",
    "config user.name someone",
    "symbolic-ref HEAD refs/heads/main",
  ]) {
    assert.deepEqual(isLocalRead(command.split(" ")), false, command);
  }
});

/** A scripted host that records which binary each call started. */
function host(overrides: Partial<GitHost> = {}) {
  const started: string[] = [];
  const base: GitHost = {
    windows: true,
    exists: () => Promise.resolve(true),
    run: (binary, args) => {
      started.push(`${binary} ${args.join(" ")}`);
      return Promise.resolve({ code: 0, stdout: EXEC_PATH, stderr: "" });
    },
  };
  return { started, host: { ...base, ...overrides } };
}

test("local reads start git.exe directly after one lookup", async () => {
  const scripted = host();
  const run = localReadRunner(scripted.host);
  await Promise.all([run(["status"]), run(["show-ref"])]);
  await run(["rev-list"]);
  assert.deepEqual(scripted.started.sort(), [
    `${DIRECT} rev-list`,
    `${DIRECT} show-ref`,
    `${DIRECT} status`,
    "git --exec-path",
  ]);
});

test("other platforms never look for a second git", async () => {
  const scripted = host({ windows: false });
  await localReadRunner(scripted.host)(["status"]);
  assert.deepEqual(scripted.started, ["git status"]);
});

test("a missing executable falls back to git", async () => {
  const scripted = host({ exists: () => Promise.resolve(false) });
  await localReadRunner(scripted.host)(["status"]);
  assert.deepEqual(scripted.started, ["git --exec-path", "git status"]);
});

test("an executable that cannot be started falls back to git", async () => {
  const started: string[] = [];
  const run = localReadRunner(
    host({
      run: (binary) => {
        started.push(binary);
        if (binary === DIRECT) return Promise.reject(new Error("denied"));
        return Promise.resolve({ code: 0, stdout: EXEC_PATH, stderr: "" });
      },
    }).host,
  );
  assert.deepEqual((await run(["status"])).code, 0);
  assert.deepEqual(started, ["git", DIRECT, "git"]);
});

test("a failed lookup falls back to git", async () => {
  const started: string[] = [];
  const run = localReadRunner(
    host({
      run: (binary, args) => {
        started.push(`${binary} ${args[0]}`);
        if (args[0] === "--exec-path") return Promise.reject(new Error("no"));
        return Promise.resolve({ code: 0, stdout: "", stderr: "" });
      },
    }).host,
  );
  await run(["status"]);
  assert.deepEqual(started, ["git --exec-path", "git status"]);
});

test("on Git for Windows the real executable is found", async (t) => {
  if (!isWindows()) return t.skip("Windows only");
  const { stdout } = await runProcess("git", ["--exec-path"]);
  const direct = directGitPath(stdout);
  if (direct === undefined) return t.skip("not Git for Windows");
  assert.deepEqual(await pathExists(direct), true);
});

test("SystemGit answers a local read the same as plain git", async () => {
  const args = ["rev-parse", "--is-inside-work-tree"];
  assert.deepEqual(
    await new SystemGit().run(args),
    await runProcess("git", args),
  );
});
