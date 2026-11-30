import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFile, cp, mkdir, rm } from "node:fs/promises";
import process from "node:process";
import { join } from "@std/path";
import {
  type Arrange,
  git,
  headOid,
  inspectAfter,
  put,
} from "./origin_head_helpers.ts";

// The default branch comes from the checkout's files when they are ordinary.
// Every other layout must still be answered by git, with git's own answer.

const symref = (work: string, text: string) =>
  put(work, "refs/remotes/origin/HEAD", text);
const pointAt = (work: string, ref: string, from = "origin/HEAD") =>
  git(work, "symbolic-ref", `refs/remotes/${from}`, ref);
const packed = async (work: string, ...args: string[]) => {
  await git(work, ...args);
  await git(work, "pack-refs", "--all");
};
const RECURSIVE = { recursive: true };

const FROM_DISK: [string, string, Arrange][] = [
  ["a fresh clone, with a packed target", "main", async () => {}],
  [
    "a loose target",
    "main",
    async (w) => put(w, "refs/remotes/origin/main", `${await headOid(w)}\n`),
  ],
  [
    "a default branch with a slash",
    "release/v1",
    async (w) => {
      await git(w, "update-ref", "refs/remotes/origin/release/v1", "HEAD");
      await pointAt(w, "refs/remotes/origin/release/v1");
      await git(w, "switch", "-c", "release/v1");
    },
  ],
];

for (const [name, expected, arrange] of FROM_DISK) {
  test(`one git process: ${name}`, async () => {
    const { calls, ...seen } = await inspectAfter(arrange);
    assert.deepEqual(seen, {
      found: expected,
      fromGit: expected,
      onDisk: expected,
    });
    assert.deepEqual(calls, ["status"]);
  });
}

const LONG = `${"a".repeat(120)}/${"b".repeat(120)}`;
/** Git lengthens a shadowed name; the answer is still the bare branch. */
const SHADOWED = "main";
/** Git for Windows cannot open the long target's path, so it has no answer. */
const LONG_ANSWER = process.platform === "win32" ? undefined : LONG;

const FALLBACKS: [string, string | undefined, Arrange][] = [
  [
    "a linked worktree, where .git is a file",
    "main",
    async (w, dir) => {
      await git(w, "worktree", "add", "-b", "side", join(dir, "linked"));
      return join(dir, "linked");
    },
  ],
  [
    "no origin/HEAD",
    "main",
    (w) => git(w, "remote", "set-head", "origin", "-d"),
  ],
  [
    "an unterminated symref",
    "main",
    (w) => symref(w, "ref: refs/remotes/origin/main"),
  ],
  [
    "a symref with CRLF",
    "main",
    (w) => symref(w, "ref: refs/remotes/origin/main\r\n"),
  ],
  [
    "origin/HEAD holding an object id",
    "main",
    async (w) => symref(w, `${await headOid(w)}\n`),
  ],
  ["a local branch as target", "main", (w) => pointAt(w, "refs/heads/main")],
  [
    "another remote as target",
    "up/dev",
    (w) => pointAt(w, "refs/remotes/up/dev"),
  ],
  ["a dangling target", "gone", (w) => pointAt(w, "refs/remotes/origin/gone")],
  [
    "a target git shortens past its trailing HEAD",
    "a",
    async (w) => {
      await git(w, "update-ref", "refs/remotes/origin/a/HEAD", "HEAD");
      await pointAt(w, "refs/remotes/origin/a/HEAD");
    },
  ],
  [
    "a branch name outside the plain set",
    "v1+x",
    async (w) => {
      await git(w, "update-ref", "refs/remotes/origin/v1+x", "HEAD");
      await pointAt(w, "refs/remotes/origin/v1+x");
    },
  ],
  [
    "a chain of symrefs",
    "trunk",
    async (w) => {
      await git(w, "update-ref", "refs/remotes/origin/trunk", "HEAD");
      await pointAt(w, "refs/remotes/origin/trunk", "origin/main");
    },
  ],
  [
    "a garbage target",
    undefined,
    (w) => put(w, "refs/remotes/origin/main", "junk\n"),
  ],
  [
    "a target name too long for a Windows path",
    LONG_ANSWER,
    async (w) => {
      const line = `${await headOid(w)} refs/remotes/origin/${LONG}\n`;
      await put(w, "packed-refs", line);
      await symref(w, `ref: refs/remotes/origin/${LONG}\n`);
    },
  ],
  [
    "a local branch named origin/main",
    SHADOWED,
    (w) => git(w, "branch", "origin/main"),
  ],
  [
    "a packed branch named origin/main",
    SHADOWED,
    (w) => packed(w, "branch", "origin/main"),
  ],
  ["a tag named origin/main", SHADOWED, (w) => git(w, "tag", "origin/main")],
  [
    "a packed tag named origin/main",
    SHADOWED,
    (w) => packed(w, "tag", "origin/main"),
  ],
  [
    "a ref named refs/origin/main",
    SHADOWED,
    (w) => git(w, "update-ref", "refs/origin/main", "HEAD"),
  ],
  [
    "a ref file at .git/origin/main",
    SHADOWED,
    async (w) => {
      await mkdir(join(w, ".git", "origin"));
      await put(w, "origin/main", `${await headOid(w)}\n`);
    },
  ],
  [
    "an unreadable packed-refs line",
    undefined,
    (w) => appendFile(join(w, ".git", "packed-refs"), "junk\n"),
  ],
  [
    "an unterminated packed-refs",
    undefined,
    (w) => appendFile(join(w, ".git", "packed-refs"), "junk"),
  ],
  [
    "a declared ref storage format",
    "main",
    async (w) => {
      await git(w, "config", "core.repositoryformatversion", "1");
      await git(w, "config", "extensions.refstorage", "files");
    },
  ],
];

for (const [name, expected, arrange] of FALLBACKS) {
  test(`git is asked: ${name}`, async () => {
    const { calls, ...seen } = await inspectAfter(arrange);
    assert.deepEqual(seen, {
      found: expected,
      fromGit: expected,
      onDisk: undefined,
    });
    assert.ok(calls.includes("symbolic-ref"), calls.join());
  });
}

/**
 * A checkout inside the clone whose `.git` git rejects. Git would answer from
 * the clone around it, although the inner ref files name another branch.
 */
const nested =
  (damage: Arrange): Arrange =>
  async (work, dir) => {
    const inner = join(work, "inner");
    await cp(join(work, ".git"), join(inner, ".git"), { recursive: true });
    await pointAt(inner, "refs/remotes/origin/inner");
    await put(inner, "refs/remotes/origin/inner", `${await headOid(inner)}\n`);
    await damage(inner, dir);
    return inner;
  };

const REJECTED: [string, Arrange][] = [
  ["without HEAD", (w) => rm(join(w, ".git", "HEAD"))],
  ["with a junk HEAD", (w) => put(w, "HEAD", "junk\n")],
  ["without objects", (w) => rm(join(w, ".git", "objects"), RECURSIVE)],
  ["with a stray commondir", (w) => put(w, "commondir", "../gone\n")],
];

for (const [name, damage] of REJECTED) {
  test(`no branch is read for a .git ${name}`, async () => {
    const { calls, found, onDisk } = await inspectAfter(nested(damage));
    assert.deepEqual([found, onDisk], [undefined, undefined]);
    assert.deepEqual(calls, ["rev-parse"]);
  });
}
