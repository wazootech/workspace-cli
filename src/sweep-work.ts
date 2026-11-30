import type { GitRunner } from "./git.ts";

// Whether a branch ever did any work of its own. Containment cannot say: a
// branch that was never committed to is in the default branch exactly as a
// fast-forwarded one is.

/** What a branch's reflog says it has done. */
export interface BranchHistory {
  /** The reflog has entries. False when it is disabled or fully expired. */
  recorded: boolean;
  /** Every entry names the same commit and none wrote it. */
  unused: boolean;
  /** Commits that an operation on this branch wrote. */
  wrote: Set<string>;
}

/** Reflog subjects of operations that always write a commit. */
const WRITES =
  /^(?:(?:commit(?: \([^)]*\))?|cherry-pick|revert|am): |(?:merge|pull)\b.*: Merge made by )/;

/** The subject a finished rebase leaves, naming the commit it rebased onto. */
const REBASED =
  /^(?:pull|rebase)\b.*(?:\(finish\)|finished): refs\/heads\/.+ onto ([0-9a-f]+)$/;

/** Read a branch's reflog, or undefined when git cannot. */
export async function branchHistory(
  g: GitRunner,
  cwd: string,
  ref: string,
): Promise<BranchHistory | undefined> {
  const result = await g.run(
    ["reflog", "show", "--format=%H %gs", ref, "--"],
    cwd,
  );
  if (result.code !== 0) return undefined;
  const seen = new Set<string>();
  const wrote = new Set<string>();
  // Oldest first, so `seen` holds where the branch had already been.
  for (const line of result.stdout.split("\n").reverse()) {
    const entry = line.trim().match(/^([0-9a-f]{40,})(?: (.*))?$/);
    if (!entry) continue;
    const [, commit, subject = ""] = entry;
    const base = subject.match(REBASED)?.[1];
    // A rebase that only fast-forwards ends on its base, or where it began.
    const rebased = base !== undefined && base !== commit && !seen.has(commit);
    const written =
      WRITES.test(subject) && subject !== "cherry-pick: fast-forward";
    if (rebased || written) wrote.add(commit);
    seen.add(commit);
  }
  const unused = seen.size === 1 && wrote.size === 0;
  return { recorded: seen.size > 0, unused, wrote };
}

/**
 * Whether the branch's own commits change any file since it left the baseline.
 * Only git's "they differ" counts: an error, such as no common ancestor,
 * establishes nothing.
 */
export async function changesFiles(
  g: GitRunner,
  cwd: string,
  baseline: string,
  ref: string,
): Promise<boolean> {
  const range = `${baseline}...${ref}`;
  const result = await g.run(
    ["diff", "--quiet", "--ignore-submodules=none", range, "--"],
    cwd,
  );
  return result.code === 1;
}
