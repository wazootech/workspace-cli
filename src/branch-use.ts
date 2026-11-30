import { isAbsolute, join } from "@std/path";
import { type GitRunner, worktreeList } from "./git.ts";
import { readDirectory, readTextFile } from "./runtime.ts";

// Whether a branch is in use, as `git branch -D` judges it: checked out in a
// worktree, or named by a rebase or bisect that has not finished. Git only
// offers that check together with a delete that cannot compare the branch's
// commit, so it is repeated here.

/** Files in a worktree's git directory that name branches in use. */
const OPERATION_FILES = [
  "rebase-merge/head-name",
  "rebase-merge/update-refs",
  "rebase-apply/head-name",
  "BISECT_START",
];

/** What `read` found, or undefined when there is nothing at that path. */
async function ifPresent<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    // ENOTDIR: a stray file where a worktree's git directory would be.
    const code = (error as { code?: string }).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

/** The git directory of the checkout and of every linked worktree. */
async function gitDirectories(g: GitRunner, cwd: string): Promise<string[]> {
  const found = await g.run(["rev-parse", "--git-common-dir"], cwd);
  if (found.code !== 0 || !found.stdout) {
    throw new Error(found.stderr || "cannot find the git directory");
  }
  const common = isAbsolute(found.stdout)
    ? found.stdout
    : join(cwd, found.stdout);
  const linked = join(common, "worktrees");
  const entries = (await ifPresent(readDirectory(linked))) ?? [];
  return [common, ...entries.map((entry) => join(linked, entry.name))];
}

/**
 * Describe what else is using `branch`, or undefined when nothing is. Throws
 * when that cannot be established.
 */
export async function branchUser(
  g: GitRunner,
  cwd: string,
  branch: string,
): Promise<string | undefined> {
  // A bisect records the short name, the others the full ref.
  const names = new Set([branch, `refs/heads/${branch}`]);
  for (const directory of await gitDirectories(g, cwd)) {
    for (const file of OPERATION_FILES) {
      const path = join(directory, file);
      const text = await ifPresent(readTextFile(path));
      if (text?.split("\n").some((line) => names.has(line.trim()))) {
        return `an unfinished rebase or bisect uses it (${path})`;
      }
    }
  }
  const listed = await worktreeList(g, cwd);
  if (listed.length === 0) throw new Error("cannot list the worktrees");
  const holder = listed.find((entry) => entry.branch === branch);
  return holder && `it is checked out at ${holder.path}`;
}
