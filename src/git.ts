import { isLocalRead, runLocalRead } from "./git-binary.ts";
import { runProcess } from "./runtime.ts";

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

export interface GitRunner {
  run(args: string[], cwd?: string): Promise<GitResult>;
}

export class SystemGit implements GitRunner {
  constructor(private readonly git: string = "git") {}

  async run(args: string[], cwd?: string): Promise<GitResult> {
    // Only the default `git` takes the shortcut: `gh` runs through here too.
    if (this.git === "git" && isLocalRead(args)) {
      return await runLocalRead(args, cwd);
    }
    return await runProcess(this.git, args, { cwd });
  }
}

/** The bare name of the branch `origin/HEAD` points at, or `main`/`master`. */
export async function defaultBranch(
  g: GitRunner,
  cwd: string,
): Promise<string | undefined> {
  const result = await g.run(
    ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"],
    cwd,
  );
  if (result.code === 0 && result.stdout) {
    // Another ref called `origin/<branch>` makes git print a longer name.
    return result.stdout.replace(/^(?:(?:refs\/)?remotes\/)?origin\//, "");
  }
  for (const candidate of ["main", "master"]) {
    const probe = await g.run(
      ["rev-parse", "--verify", `refs/remotes/origin/${candidate}`],
      cwd,
    );
    if (probe.code === 0) {
      return candidate;
    }
  }
  return undefined;
}

export interface AheadBehind {
  ahead: number;
  behind: number;
}

/**
 * Distance from the checked-out branch's configured upstream, with `ref`, the
 * full name of that upstream, counted against when status gives no distance.
 */
export async function branchAb(
  g: GitRunner,
  cwd: string,
  ref: string,
): Promise<AheadBehind | undefined> {
  const porcelain = await g.run(["status", "--porcelain=v2", "--branch"], cwd);
  if (porcelain.code === 0) {
    for (const line of porcelain.stdout.split("\n")) {
      const match = line.trim().match(/^# branch\.ab \+(\d+) -(\d+)$/);
      if (match) {
        return { ahead: Number(match[1]), behind: Number(match[2]) };
      }
    }
  }
  return await revListAb(g, cwd, ref);
}

/** Commits `HEAD` is ahead of and behind `ref`. Pass a full ref name. */
export async function revListAb(
  g: GitRunner,
  cwd: string,
  ref: string,
): Promise<AheadBehind | undefined> {
  const count = await g.run(
    ["rev-list", "--left-right", "--count", `HEAD...${ref}`],
    cwd,
  );
  if (count.code !== 0 || !count.stdout) {
    return undefined;
  }
  const [ahead, behind] = count.stdout.split(/\s+/).map(Number);
  return { ahead, behind };
}

export async function configuredUpstream(
  g: GitRunner,
  cwd: string,
  branch: string,
): Promise<string | undefined> {
  const remote = (
    await g.run(["config", "--get", `branch.${branch}.remote`], cwd)
  ).stdout;
  const merge = (
    await g.run(["config", "--get", `branch.${branch}.merge`], cwd)
  ).stdout;
  return remote && merge
    ? `${remote}/${merge.replace(/^refs\/heads\//, "")}`
    : undefined;
}

export async function hasRef(
  g: GitRunner,
  cwd: string,
  ref: string,
): Promise<boolean> {
  const result = await g.run(["show-ref", "--verify", "--quiet", ref], cwd);
  return result.code === 0;
}

export async function hasDefaultBranchWorktree(
  g: GitRunner,
  cwd: string,
  defaultBranchName: string,
): Promise<boolean> {
  const result = await g.run(["worktree", "list", "--porcelain"], cwd);
  if (result.code !== 0) return false;
  return result.stdout
    .split("\n")
    .some((line) => line === `branch refs/heads/${defaultBranchName}`);
}

export async function fetch(g: GitRunner, cwd: string): Promise<boolean> {
  return (await g.run(["fetch", "--prune"], cwd)).code === 0;
}

export async function fastForwardMerge(
  g: GitRunner,
  cwd: string,
  ref: string,
): Promise<boolean> {
  return (await g.run(["merge", "--ff-only", ref], cwd)).code === 0;
}

export async function clone(
  g: GitRunner,
  url: string,
  dir: string,
): Promise<GitResult> {
  return await g.run(["clone", url, dir]);
}

/** One entry from `git worktree list --porcelain`. */
export interface WorktreeEntry {
  path: string;
  head: string;
  /** Branch name, or undefined for a detached-HEAD worktree. */
  branch?: string;
  /** Set by `git worktree lock`. */
  locked?: boolean;
}

/**
 * Parse `git worktree list --porcelain`. The first entry is always the main
 * worktree; callers treat every later entry as a candidate. Discovery comes
 * from git rather than from directory layout so no on-disk convention is
 * imposed (see ADR-0005).
 */
export async function worktreeList(
  g: GitRunner,
  cwd: string,
): Promise<WorktreeEntry[]> {
  const result = await g.run(["worktree", "list", "--porcelain"], cwd);
  if (result.code !== 0) return [];
  const entries: WorktreeEntry[] = [];
  let current: WorktreeEntry | undefined;
  for (const raw of result.stdout.split("\n")) {
    const line = raw.trim();
    if (line === "") {
      current = undefined;
      continue;
    }
    if (line.startsWith("worktree ")) {
      current = { path: line.slice("worktree ".length), head: "" };
      entries.push(current);
      continue;
    }
    if (!current) continue;
    if (line.startsWith("HEAD ")) {
      current.head = line.slice("HEAD ".length);
    } else if (line.startsWith("branch refs/heads/")) {
      current.branch = line.slice("branch refs/heads/".length);
    } else if (line === "detached") {
      current.branch = undefined;
    } else if (line === "locked" || line.startsWith("locked ")) {
      current.locked = true;
    }
  }
  return entries;
}

/** Resolve the tree object a ref points at, or undefined when it does not exist. */
export async function treeHash(
  g: GitRunner,
  cwd: string,
  ref: string,
): Promise<string | undefined> {
  const result = await g.run(
    ["rev-parse", "--verify", "--quiet", `${ref}^{tree}`],
    cwd,
  );
  return result.code === 0 && result.stdout ? result.stdout : undefined;
}

/** Number of commits in a rev-list range, or undefined when unresolvable. */
export async function revListCount(
  g: GitRunner,
  cwd: string,
  range: string,
): Promise<number | undefined> {
  const result = await g.run(["rev-list", "--count", range], cwd);
  if (result.code !== 0 || !result.stdout) return undefined;
  const count = Number(result.stdout.trim());
  return Number.isNaN(count) ? undefined : count;
}

/** Delete a local branch. `force` uses -D so rewritten merges are removable. */
export async function deleteBranch(
  g: GitRunner,
  cwd: string,
  branch: string,
  force = true,
): Promise<boolean> {
  return (await g.run(["branch", force ? "-D" : "-d", branch], cwd)).code === 0;
}

/** Delete a remote-tracking branch on the given remote. */
export async function deleteRemoteBranch(
  g: GitRunner,
  cwd: string,
  remote: string,
  branch: string,
): Promise<boolean> {
  return (await g.run(["push", remote, "--delete", branch], cwd)).code === 0;
}
