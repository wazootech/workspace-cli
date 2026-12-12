import type { AheadBehind, GitRunner } from "./git.ts";

/** What one `git status --porcelain=v2 --branch` call says about a checkout. */
export interface CheckoutStatus {
  /** Checked-out branch. Absent on a detached HEAD. */
  branch?: string;
  /** Upstream as git abbreviates it, such as `origin/main`. */
  upstream?: string;
  /** Distance from the upstream. Absent when git cannot compare the two. */
  aheadBehind?: AheadBehind;
  dirty: boolean;
  /** Git's message when status itself failed; nothing else is known then. */
  error?: string;
}

/** Parse porcelain v2 output: `# ` lines are headers, every other is a change. */
export function parseCheckoutStatus(stdout: string): CheckoutStatus {
  const status: CheckoutStatus = { dirty: false };
  for (const raw of stdout.split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    if (!line.startsWith("# ")) {
      status.dirty = true;
      continue;
    }
    const [, key, ...values] = line.split(" ");
    const value = values.join(" ");
    if (key === "branch.head" && value !== "(detached)") {
      status.branch = value;
    } else if (key === "branch.upstream") {
      status.upstream = value;
    } else if (key === "branch.ab") {
      const match = value.match(/^\+(\d+) -(\d+)$/);
      if (match) {
        status.aheadBehind = {
          ahead: Number(match[1]),
          behind: Number(match[2]),
        };
      }
    }
  }
  return status;
}

/**
 * Read a checkout's branch, upstream distance and cleanliness in one process.
 * `--no-optional-locks` keeps this read from taking `index.lock`, so it cannot
 * make a commit running in the same checkout fail.
 */
export async function checkoutStatus(
  g: GitRunner,
  cwd: string,
  { ignoreUntracked = false }: { ignoreUntracked?: boolean } = {},
): Promise<CheckoutStatus> {
  const args = [
    "--no-optional-locks",
    "status",
    "--porcelain=v2",
    "--branch",
    "--ahead-behind",
    // Only the workspace root opts out, regardless of status.showUntrackedFiles.
    ignoreUntracked ? "--untracked-files=no" : "--untracked-files=normal",
  ];
  const result = await g.run(args, cwd);
  if (result.code !== 0) {
    const error = result.stderr || `git status exited ${result.code}`;
    return { dirty: false, error };
  }
  return parseCheckoutStatus(result.stdout);
}
