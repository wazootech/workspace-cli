/** Clones disturbed in one way each, for the default-branch tests. */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "@std/path";
import { defaultBranch, type GitResult, type GitRunner } from "@/git.ts";
import { readOriginHead } from "@/origin-head.ts";
import { inspectRepo } from "@/repo-inspect.ts";
import { makeTempDir } from "./helpers.ts";
import { g, makeRepoWithMain, removeTempDir } from "./sweep_helpers.ts";

/** Disturb a clone. Returns another path to inspect instead of it, if any. */
export type Arrange = (work: string, dir: string) => Promise<unknown>;

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await g.run(args, cwd);
  assert.equal(result.code, 0, `${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
}

/** Write a file inside the clone's `.git`. */
export const put = (work: string, file: string, text: string) =>
  writeFile(join(work, ".git", file), text);

export const headOid = (work: string) => git(work, "rev-parse", "HEAD");

/**
 * Arrange a clone, then report what an inspection found, which git commands it
 * ran, what the files alone say, and what asking git directly says.
 */
export async function inspectAfter(arrange: Arrange) {
  const dir = await makeTempDir();
  try {
    const work = await makeRepoWithMain(dir, "a");
    const other = await arrange(work, dir);
    const checkout = typeof other === "string" && other ? other : work;
    const calls: string[] = [];
    const runner: GitRunner = {
      run(args: string[], cwd?: string): Promise<GitResult> {
        calls.push(args.find((arg) => !arg.startsWith("-")) ?? "");
        return g.run(args, cwd);
      },
    };
    const { defaultBranch: found } = await inspectRepo(runner, checkout);
    const onDisk = await readOriginHead(checkout);
    const fromGit = await defaultBranch(g, checkout);
    return { found, fromGit, onDisk, calls };
  } finally {
    await removeTempDir(dir);
  }
}
