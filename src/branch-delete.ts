import { branchUser } from "./branch-use.ts";
import type { GitRunner } from "./git.ts";

// Deleting a branch, here and on a remote. Only a branch is ever deleted, and
// only while it points at a commit the caller has accounted for.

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

/** What became of a remote branch. Only `DELETED` changed the remote. */
export type RemoteDeletion =
  | { kind: "DELETED" | "ABSENT" }
  | { kind: "UNPROVEN"; at: string }
  | { kind: "FAILED"; reason: string };

const failed = (why: string): RemoteDeletion => ({
  kind: "FAILED",
  reason: why,
});

/**
 * Delete `refs/heads/<branch>` on a remote while it points at one of the
 * `proven` commits. The ref is spelled out because git takes a short name for a
 * tag when there is no such branch.
 */
export async function deleteRemoteBranch(
  g: GitRunner,
  cwd: string,
  remote: string,
  branch: string,
  proven: string[],
): Promise<RemoteDeletion> {
  const ref = `refs/heads/${branch}`;
  // Ask where a push goes, which need not be where a fetch comes from.
  const query = ["remote", "get-url", "--push", "--all", remote];
  const urls = await g.run(query, cwd);
  if (urls.code !== 0) return failed(urls.stderr);
  const held: string[] = [];
  for (const url of urls.stdout.split("\n")) {
    const listed = await g.run(["ls-remote", url.trim(), ref], cwd);
    if (listed.code !== 0) return failed(listed.stderr);
    // ls-remote matches the tail of a name, so take only the exact ref.
    for (const line of listed.stdout.split("\n")) {
      const [commit, name] = line.trim().split("\t");
      if (name === ref) held.push(commit);
    }
  }
  if (held.length === 0) return { kind: "ABSENT" };
  const other = held.find((commit) => !proven.includes(commit));
  if (other !== undefined) return { kind: "UNPROVEN", at: other };
  // The lease makes the remote refuse if the branch has moved since.
  const lease = `--force-with-lease=${ref}:${held[0]}`;
  const pushed = await g.run(["push", lease, remote, `:${ref}`], cwd);
  return pushed.code === 0 ? { kind: "DELETED" } : failed(pushed.stderr);
}
