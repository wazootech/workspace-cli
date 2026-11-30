import { branchUser } from "./branch-use.ts";
import type { GitRunner } from "./git.ts";

// Deleting a local branch, only while it points at the commit the caller has
// accounted for.

/** A full commit id. Git reads an all-zero one as "whatever the ref is now". */
const COMMIT = /^(?!0+$)[0-9a-f]{40,}$/;

const reason = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Drop `branch.<name>.*`, as `git branch -D` does. */
async function removeBranchConfig(
  g: GitRunner,
  cwd: string,
  branch: string,
): Promise<string | undefined> {
  const section = `branch.${branch}`;
  const removed = await g.run(["config", "--remove-section", section], cwd);
  if (removed.code === 0) return undefined;
  // It also fails when there was nothing to remove.
  const keys = await g.run(["config", "--local", "--name-only", "--list"], cwd);
  const left = keys.stdout.split("\n").some((key) => {
    // A longer branch name, such as `<name>.x`, leaves a dot behind.
    const rest = key.trim().slice(section.length + 1);
    return key.startsWith(`${section}.`) && !rest.includes(".");
  });
  if (keys.code === 0 && !left) return undefined;
  return `branch ${branch} is deleted, but its configuration remains: ${removed.stderr}`;
}

/**
 * Delete a local branch, but only while it still points at `tip` and nothing
 * else is using it. Returns what went wrong, if anything did.
 */
export async function deleteBranch(
  g: GitRunner,
  cwd: string,
  branch: string,
  tip: string,
): Promise<string | undefined> {
  const kept = (why: string) => `branch ${branch} is kept: ${why}`;
  if (!COMMIT.test(tip)) return kept("the sweep saw no commit on it");
  try {
    const user = await branchUser(g, cwd, branch);
    if (user !== undefined) return kept(user);
  } catch (error) {
    return kept(`cannot tell whether it is in use: ${reason(error)}`);
  }
  // Compare and delete in one step. `--no-deref` keeps a symbolic ref's target.
  const ref = `refs/heads/${branch}`;
  const args = ["update-ref", "--no-deref", "-d", ref, tip];
  const deleted = await g.run(args, cwd);
  if (deleted.code !== 0) return kept(deleted.stderr || "update-ref failed");
  return await removeBranchConfig(g, cwd, branch);
}
