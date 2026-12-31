# ADR-0006: `wspace sweep` removes merged worktrees, without managing them

- Status: accepted
- Date: 2026-09
- Amends: ADR-0005
- Related: ADR-0002 (conservative update policy), issues
  [#153](https://github.com/wazootech/workspace-cli/issues/153) and
  [#170](https://github.com/wazootech/workspace-cli/issues/170)

## Context

ADR-0005 removed `wspace worktree add|list|remove` and the `worktreesDirectory`
key, on the grounds that the CLI should not own worktree _management_: worktrees
are managed with raw `git worktree`, and each workspace's `AGENTS.md` owns where
they live.

That left a real gap. Reclaiming a workspace after a merge is a seven-step
ritual repeated per repository:

1. merge the PR,
2. `git worktree remove worktrees/<repo>/<feature>` — which on Windows usually
   fails with `Filename too long`,
3. hand-purge the leftover directory,
4. `git worktree prune`,
5. `git branch -D <feature>`,
6. `git push origin --delete <feature>`,
7. `git merge --ff-only origin/main` in the canonical checkout.

Every one of those steps is a chance to delete the wrong thing, and the
long-path failure in step 2 is not something `git worktree remove` can recover
from on its own. Repeating this by hand across ~40 repositories is how stale
worktrees accumulate.

A sweep appears to violate ADR-0005. It does not, for one reason: **ADR-0005
point 6 deliberately kept a read-only `git worktree list --porcelain` guard in
`wspace update`**, justified as _"safety, not management."_ ADR-0005's concern
was CLI ownership of worktree _creation and placement_, not awareness of them. A
sweep lives in exactly that carve-out.

## Decision

Add `wspace sweep`: remove every linked worktree in the workspace whose branch
is already merged.

1. **Discovery comes from git, not from paths.** For each managed repository
   (and the workspace root, which is not a manifest entry), run
   `git worktree list --porcelain` and treat every entry after the first — the
   main worktree — as a candidate. No directory is globbed and no location
   convention is imposed or assumed. Branch names are read from git, never
   inferred from the worktree leaf name, which routinely differs
   (`world-id-hard-cutover`, `feat/frontmatter-fields`).

2. **A real git checkout is required before any git command runs.** Without this
   guard, a non-repo directory in the repositories tree (e.g. a
   `repos/worktrees/` directory) makes `git -C <dir> worktree list` walk up and
   report an _ancestor_ repository's worktrees, leaking root state into a child
   repository's sweep. This mirrors the `.git` guard `collectStatus` uses.

3. **A merge must be proven, offline, before anything is deleted.** The proof
   ladder is cheapest-first: tree equality, then an empty diff, then zero
   commits ahead of the baseline. These tiers are what authorise cleanup of
   rebase and squash merges, whose commits have different SHAs than anything on
   the default branch and which `git branch -d` refuses to delete. **The
   empty-diff tier was later removed; see the last amendment.**

4. **The baseline is `origin/<default>`** when that ref exists, falling back to
   the local default branch. This is load-bearing: immediately after a merge the
   canonical checkout is usually still _behind_ `origin/<default>`, so proving
   against the local ref would refuse cleanup in exactly the case the command
   exists for.

5. **Two gates refuse to act**, each overridable with `--force`: the merge proof
   (gate 1) and a clean `git status --porcelain` in the worktree, untracked
   files included (gate 2). The default branch and the main worktree are never
   targets at all, and detached-HEAD worktrees are skipped because they have no
   branch to prove.

6. **`--delete-remote` is opt-in.** A sweep must never silently delete a remote
   ref; local cleanup alone reports `SKIPPED_REMOTE`.

7. **Refusals are reported, not fatal.** The exit code is non-zero only when a
   mutation actually broke (`FAILED`), matching `update`'s conservative-update
   tone from ADR-0002 rather than `check`'s stricter contract. `--strict`
   promotes refusals for use in scripts.

8. **`--dry-run` proves but does not mutate or reach the network.** Unlike a
   naive preview, it still runs the proof ladder, so it surfaces the refusal a
   real run would produce rather than exiting 0 with "proof unavailable".

9. **When `git worktree remove` fails, the directory is purged by escalating
   strategies** (`Deno.remove` recursive, then a Windows verbatim `\\?\` path,
   then an empty-source `robocopy /MIR` and a verbatim `rmdir`; `rm -rf` on
   POSIX) and the worktree is pruned. The strategy that worked is reported.
   Mutations happen in order: remove, prune, `branch -D`, optional remote
   delete.

## Consequences

- Reclaiming a merged branch becomes one command instead of seven, workspace
  wide, and is safe to run unattended: it acts only on proven merges and clean
  trees, and degrades to a reported refusal otherwise.
- The CLI still does not create, place, or name worktrees. A workspace remains
  free to keep them anywhere, and ADR-0005's removal of
  `worktree add|list|remove` and the `worktreesDirectory` key stands.
- The sweep surface is read-mostly discovery plus a narrow, well-gated delete.
  This is the "safety, not management" line ADR-0005 drew, now applied to
  removal instead of only to `update`'s fast-forward guard.
- `wspace sweep` does not fast-forward the canonical checkout. That stays the
  job of `wspace update`, which already does it under ADR-0002, so the two
  commands compose instead of overlapping: `wspace sweep && wspace update`.
- Merged branches that never had a worktree are out of scope; the command acts
  on linked worktrees, which is where the worktree-isolation pattern leaves its
  residue.
- The remote-proof tier (`gh pr view <branch> --json state`) was deliberately
  **not** implemented at first. The offline tiers cover the rebase cases that
  plain `git branch -d` mishandles, and keeping the common path free of network
  calls keeps a workspace-wide sweep fast. Revisit if proof coverage proves
  insufficient in practice. **Superseded by the amendment below.**

## Amendment (2026-11): a remote proof tier for squash merges

Coverage proved insufficient (#170). After a squash merge the default branch has
moved on, so tree equality and ancestry both fail for the feature branch, and
`wspace sweep --dry-run` reported `SKIP_NOT_MERGED` for branches whose PRs were
merged. Decision 3's ladder gains a last rung:

- **Remote tier.** When every offline tier fails and a `gh` runner is available,
  run `gh pr list --head <branch> --base <default> --state merged`. The branch
  is proven merged when a returned PR's `headRefOid` equals the branch tip, or
  that head commit's tree equals the branch tip's tree (the local tip was
  rebased or reworded). Detail: `PR #N merged, tip == PR head` or
  `PR #N merged, tip tree == PR head`. A tip that has new content past the PR
  head matches neither and is never swept, so post-merge work is safe.
- **It is the last resort.** It runs only for branches the offline tiers could
  not prove, so a sweep of already-proven branches makes no `gh` call.
- **It degrades to the offline result.** If `gh` is not installed, not
  authenticated, offline, or returns malformed output, the tier yields no proof
  and the row retains its offline verdict (`SKIP_NOT_MERGED` or `SKIP_NO_WORK`).
  The detail reports the lookup failure. A successful search with no match
  and an explicit `--offline` run keep the original detail.
- **Decision 8 is relaxed, narrowly.** `--dry-run` still never mutates and never
  runs `git fetch`, but it may issue the read-only `gh pr list` query, because a
  dry run that cannot see a squash merge would not report what a real run does.
  A real run additionally fetches `refs/pull/<n>/head` when the PR head commit
  is absent locally, to compare trees; a dry run skips that fetch and simply
  finds no proof in that case.
- **Gates are unchanged.** The clean-tree gate and `--force` apply to a
  PR-proven branch exactly as to an offline-proven one.

## Amendment (2026-11): the gates fail closed

`sweep` deleted uncommitted work when it could not read a worktree (#193). A
failed `git status` counted as clean, git then refused the removal, and decision
9's purge deleted the directory anyway. This amends decisions 5 and 9.

- **Cleanliness must be established.** A status that fails, or that exits 0 but
  could not open a directory, is `SKIP_UNREADABLE`, as is a missing worktree
  directory. The status call spells out `--untracked-files=normal`, so
  `status.showUntrackedFiles=no` cannot hide a new file.
- **A lock holds.** A locked worktree is `SKIP_LOCKED`. `--force` does not
  override it.
- **The purge only finishes what git began.** Git drops a worktree's
  registration only once it has started deleting it. After a failed
  `git worktree remove`, a worktree still registered was refused: the row is
  `FAILED` and nothing is deleted. Only an unregistered one is purged, which
  covers the long-path failure the purge exists for. An unreadable worktree list
  counts as registered.
- **`--force` is passed to git**, so git itself removes a dirty tree.
- **Consequence:** a worktree git declines to remove for another reason, such as
  one containing submodules, is now reported rather than purged.

## Amendment (2026-11): a branch must have done work

`sweep` deleted new worktrees and their branches
([#179](https://github.com/wazootech/workspace-cli/issues/179)). A branch with
no commits equals the default branch, or is contained in it once that moves on,
so every offline tier of decision 3 accepted it. This amends decisions 3 and 5:
the merge-proof gate now asks both whether the branch did work and whether that
work is merged, and answers `SKIP_NO_WORK` when the first cannot be shown.

- **A branch that never moved is kept.** When every entry of the branch's reflog
  names one commit and none wrote it, the branch has done nothing, whatever it
  was created from. No merge proof, local or remote, overrides this. A reflog git
  cannot read keeps the branch too.
- **A local proof counts only for a tip the branch wrote.** Local refs show a
  merge when the tip is already in the default branch (fast-forward or merge
  commit), or by tree equality. A new branch passes the same checks, so the
  reflog must also show that an operation on this branch wrote the tip: `commit`,
  `cherry-pick`, `revert`, `am`, a merge commit, or a rebase that rewrote
  commits. Fast-forwards, resets and rebases that rewrite nothing are not work.
- **Otherwise `gh` must vouch.** A merged PR from this branch name into the
  default branch must have the tip as its head or, for a branch ahead of the
  default branch, a head with the same tree. For a tip already in the default
  branch only the same head counts, because its tree is just a default-branch
  tree.
- **Without a reflog, commits of its own still count.** With the reflog disabled
  or fully expired, a branch ahead of the default branch can still be proven
  locally, as before. A tip already in the default branch then needs `gh`.
- **Commits of its own must change files.** A branch ahead of the baseline must
  also differ from the commit it forked from, however it was proven. Empty
  commits and merges of the default branch otherwise match the baseline
  trivially.
- **The empty-diff tier is removed** (decision 3). Between two different trees,
  `git diff --quiet` reports nothing when something hides the difference:
  `diff.ignoreSubmodules`, a submodule's `ignore` setting (also from a committed
  `.gitmodules`) or a `textconv` driver, and each let a sweep delete unmerged
  work. `--ignore-submodules=none` does not stop a driver. Without any of these
  it fires only for tree objects git does not write itself, such as a legacy
  `100664` file mode or an empty subdirectory entry, and those are now kept.
- **Every ref is read fully qualified** (amends decision 4). Git resolves a short
  name to a tag or local branch before a remote-tracking ref, so the proof reads
  `refs/heads/<branch>` and `refs/remotes/origin/<default>`, or
  `refs/heads/<default>` as the fallback. A tag named like the branch, a local
  branch named `origin/<default>` and a tag named `<default>` each let a sweep
  delete unmerged work. The same local branch makes git report the default branch
  as `remotes/origin/<default>`, which `sweep` reduces to `<default>`, so the
  default branch stays untargetable.
- **`--force` is the override.** No narrower flag was added.

Rejected: requiring an upstream or comparing against the ref the branch was
created from. `git worktree add -b <name> <path> origin/main` sets an upstream by
default, and a new branch created from a remote branch has one too. A creation
ref that has since moved says nothing about the branch.

What the evidence cannot distinguish. These are **kept** although their content
is merged:

- a branch that never moved but already carried merged commits: a review
  checkout of a remote branch, or `git switch -c` after committing on a detached
  HEAD;
- a branch fast-forwarded or reset to the default branch after its own work
  landed, which is the same as one being reused for the next task;
- a tip the branch only pulled or reset to, such as a commit added on GitHub
  before the merge, unless `gh` reports a merged PR for it;
- a fast-forward or merge-commit branch whose reflog is disabled
  (`core.logAllRefUpdates=false`) or expired, unless `gh` reports its tip;
- a branch whose commits were written without a recognised reflog subject
  (`GIT_REFLOG_ACTION`, `git update-ref`), unless `gh` reports a merged PR;
- a branch whose partly expired reflog holds only entries for one commit that
  wrote nothing;
- a squash-merged branch that then merged the default branch back in, because it
  no longer differs from its fork point.

These are **removed** although the worktree may still be wanted:

- with the reflog disabled or fully expired, a new branch created from or reset
  onto a squash- or rebase-merged remote branch, which looks like the branch that
  did that work;
- a branch still on its own merged commit, even when its owner means to go on
  working there, including one reset back to an earlier commit of its own;
  locking the worktree (`git worktree lock`) holds it;
- a branch that has moved since creation and that `gh` matches to a merged PR of
  the same name, whoever wrote the commits;
- a new branch that reuses the name of a merged PR, was fast-forwarded and sits
  exactly on that PR's head.

## Amendment (2026-11): only the judged commit is deleted

`sweep` could delete commits no proof had covered: one made between the proof and
the removal went with `git branch -D`
([#205](https://github.com/wazootech/workspace-cli/issues/205)). This amends
decision 9.

- **One commit is judged.** It is the head `git worktree list` reported for the
  worktree. The proof reads that commit, and the local deletion is held to it.
- **`--force` is held to the same commit.** It overrides the merge-proof and
  clean-tree gates for what the sweep saw. It does not extend to commits that
  arrive afterwards.
- **A worktree that changed is kept.** It is listed again just before removal. A
  moved branch, another branch or a detached `HEAD` is `SKIP_MOVED`.
- **The local branch is compared and deleted in one step**, with
  `git update-ref --no-deref -d refs/heads/<branch> <commit>` in place of
  `branch -D`. An all-zero id, which git reads as "any value", deletes nothing.
- **What `branch -D` also did is repeated.** A branch checked out in a worktree,
  or named by an unfinished rebase or bisect, is kept, as is one whose use cannot
  be established. `branch.<name>.*` configuration is removed.
- **A branch kept after its worktree was removed is `FAILED`**, and the remote
  branch is then left alone.

Rejected: keeping `git branch -D` after reading the tip again, which cannot
compare and delete in one step.

Two narrow windows remain. A commit made on a detached `HEAD` between the second
listing and `git worktree remove` leaves with the directory. A branch checked out
elsewhere between the in-use check and the delete is not noticed, as the check
inside `git branch -D` is not atomic either.

## Amendment (2026-11): only a judged remote branch is deleted

`git push origin --delete <branch>` deleted a tag of that name when the remote
had no such branch, and a branch someone had pushed to after the merge
([#208](https://github.com/wazootech/workspace-cli/issues/208)). This amends
decision 6.

- **Only a branch is deleted.** `refs/heads/<branch>` is spelled out, so a tag of
  the same name is out of reach.
- **Only at a commit the sweep judged:** the listed commit, or the head of the
  merged PR that proved it. A removal forced without a proof accounts for the
  listed commit alone.
- **The branch is read from each push URL**, and deleted by a
  `--force-with-lease` push, so the remote refuses if it moves again.
- **A remote branch holding any other commit is kept**
  (`SKIP_REMOTE_UNPROVEN`), even an older one.
- **One already gone is `REMOVED`**, and the row says so. A remote that cannot be
  read, or that refuses the delete, is `FAILED`.

Rejected: also deleting a remote commit that is merely contained in the default
branch, which a branch name newly reused for other work is too.

## Amendment (2026-12): a nested repository holds the worktree

`sweep` deleted Git repositories inside a merged worktree, with commits that
existed nowhere else
([#272](https://github.com/wazootech/workspace-cli/issues/272)). `git status`
leaves out ignored content, and manifest checkouts sit in ignored folders.

- **A worktree that holds another repository is kept** (`SKIP_NESTED_REPO`), and
  the row names it. A repository is a directory with a `.git` entry of any kind,
  or a bare repository (`HEAD`, `objects`, `refs`) with any file git does not track. It
  is not opened to see whether it was pushed: stashes, ignored files and
  unfinished work would be lost all the same.
- **`--force` does not override it.** `--force` speaks for the worktree and its
  branch, not for another repository.
- **Every directory is searched**, `node_modules` included, so none is missed
  without saying so. A directory that cannot be read holds the worktree
  (`SKIP_UNREADABLE`). The search comes last, so only a worktree about to be
  removed pays for it.
- **Links are not followed.** Removing a worktree removes a symbolic link, not
  its target. Git for Windows, however, empties the directory a junction points
  to, so on Windows a link with an absolute target, as every junction has, holds
  the worktree when it leads to a directory outside it (`SKIP_OUTSIDE_LINK`).
- **Submodules are left to git**, which refuses to remove a worktree that has
  one. With `--force` they are removed as before, unpushed commits included.

Rejected: listing ignored paths with git, which still leaves the ignored trees to
be searched, and skipping `node_modules`, which would miss a repository there.

A repository created between the search and `git worktree remove` is not noticed.
