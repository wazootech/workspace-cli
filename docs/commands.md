# Commands

Every command finds `workspace.json` by walking up from the current directory.
Pass `--manifest <path>` to override that.

## Safety

`update`, `install`, `add` and `remove` refuse to touch dirty repositories,
feature branches, missing repositories or unmanaged checkouts.

## check

```sh
wspace check [--json] [--strict] [--workspace <name>] [--tags <list>]
```

Read-only. Output is plain text; `--json` gives structured results.

| Exit | Meaning                                                  |
| ---- | -------------------------------------------------------- |
| `0`  | Clean. `FEATURE_CLEAN` and `UNMANAGED` also exit `0`.    |
| `1`  | A repository is dirty, diverged, missing or out of sync. |

`--strict` treats every stray as a failure.

| State           | Meaning                                               |
| --------------- | ----------------------------------------------------- |
| `CLEAN`         | No local changes, and the branch matches its upstream |
| `DIRTY`         | Uncommitted changes                                   |
| `FEATURE_CLEAN` | A clean feature branch, pushed or not                 |
| `DIVERGED`      | Differs from upstream, such as `1 ahead, 0 behind`    |
| `UNKNOWN`       | State could not be determined                         |
| `MISSING`       | Not cloned                                            |
| `UNMANAGED`     | A stray (see below)                                   |
| `ERROR`         | `git status` failed; git's message is shown           |

- To make a `DIVERGED` default branch `CLEAN`, push and merge the work into the
  remote default branch, then run `wspace update`.
- Managed checkouts count untracked files, even with
  `status.showUntrackedFiles=no`.
- Strays are non-Git directories, files and unmanaged checkouts under the
  repositories or workspaces directory. Git checkouts at the workspace root also
  count, named `(stray) <name>` and tagged if they duplicate a declared
  repository.
- A workspace root that is a Git checkout is reported first, as
  `(workspace root)`, and fails the check when not clean. Its untracked files,
  such as `repos/` and `worktrees/`, never make it dirty.
- `--workspace <name>` and `--tags <list>` leave the root out.
- A checkout with a `.git` directory that Git rejects (for example, no `HEAD`)
  is also `ERROR`. `update` leaves `ERROR` checkouts alone (`INVALID`), and
  `sweep` removes nothing for them.

`check` and `update` handle up to eight repositories at a time and report them
in manifest order.

## update

```sh
wspace update [--dry-run] [--workspace <name>] [--tags <list>]
```

Fetches remotes and fast-forwards only clean default branches, including the
workspace root when it is a Git repository. It never resets, rebases, stashes or
rewrites history.

- It merges only `refs/remotes/origin/<default>`, never a local branch or tag
  called `origin/<default>`.
- A clean checkout with a detached `HEAD` is skipped before fetching, as
  `SKIP_FEATURE` with the detail `detached HEAD`. Dry runs do the same.
- `--workspace <name>` updates only that sub-workspace, not the root.

## sweep

```sh
wspace sweep [--dry-run] [--json] [--delete-remote] [--force] [--strict] [--offline]
  [--tags <list>]
```

Removes every linked worktree whose branch is merged, workspace-wide, including
the root's own. Worktrees come from `git worktree list`, so they can live
anywhere. Run `wspace sweep && wspace update` to clean up and fast-forward.

### What counts as merged

Nothing is deleted until the branch is shown to have done work, and that work is
shown to be merged.

- **Offline proof:** the tip is already in the default branch (fast-forward or
  merge commit), or the trees are equal. Tree equality covers rebase merges that
  `git branch -d` refuses.
- **Proof of work:** the reflog must show that the branch wrote its tip. With the
  reflog disabled or expired, commits beyond the default branch count instead.
- **GitHub proof:** anything else, such as a squash merge, is checked with `gh`.
  A PR from the branch must be merged into the default branch. Its head must
  equal the branch tip or, for a branch ahead of it, have the same tree.
  `--offline` skips this. If the lookup fails, the row keeps its offline verdict
  and shows the GitHub error in `detail`.

### Options

- `--delete-remote` also deletes the remote branch. Only a branch is deleted,
  never a tag, and only while it holds the judged commit or the merged PR's
  head. Otherwise the row is `SKIP_REMOTE_UNPROVEN`.
- `--force` overrides the merge-proof and clean-tree checks, including
  `SKIP_NO_WORK`. It never overrides a lock, a local entry, a nested repository
  or an outside link. **It deletes submodules, with any unpushed commits and
  uncommitted work.**
- `--dry-run` judges up to eight repositories at once. A real run takes them one
  at a time.
- `--strict` makes refusals fail the run. By default, only a failed change does.

### Skipped rows

| Status                 | Why the worktree stays                                  |
| ---------------------- | ------------------------------------------------------- |
| `SKIP_NOT_MERGED`      | The merge is not proven                                 |
| `SKIP_NO_WORK`         | No proof the branch did work (see below)                |
| `SKIP_DIRTY`           | Uncommitted changes                                     |
| `SKIP_LOCKED`          | Locked worktree                                         |
| `SKIP_UNREADABLE`      | Git can't tell if it is clean (see below)               |
| `SKIP_NESTED_REPO`     | Holds another Git repository; move or delete that first |
| `SKIP_OUTSIDE_LINK`    | Windows: a junction or absolute link points outside it  |
| `SKIP_LOCAL`           | A local manifest entry                                  |
| `SKIP_DETACHED`        | Detached `HEAD`                                         |
| `SKIP_DEFAULT`         | On the default branch                                   |
| `SKIP_MOVED`           | Gained a commit or switched branch during the run       |
| `SKIP_REMOTE_UNPROVEN` | The remote branch holds something else                  |

- `SKIP_NO_WORK`: the branch has not moved since creation, its commits change no
  files, or nothing shows it wrote its tip. Examples are a new worktree, or one
  reset or fast-forwarded to the default branch. Offline, it also covers a
  merged branch whose reflog is disabled or expired.
- `SKIP_UNREADABLE`: a broken index, a missing or unopenable directory, or no
  `.git` entry of its own. `--force` does not override the last, because Git may
  report the enclosing repository's status.
- `SKIP_NESTED_REPO` names the repository, even one in an ignored folder such as
  `repos/`.
- Git for Windows empties the directory a junction points to, hence
  `SKIP_OUTSIDE_LINK`.

A directory is purged only after Git began removing it and could not finish. When
Git refuses, the row is `FAILED` and nothing is deleted. A sweep deletes only the
commit it judged, even with `--force`. A branch is kept (`FAILED`) if it moved
after its worktree was removed, or is checked out, rebased or bisected
elsewhere. See [ADR-0005](adr/0005-drop-secrets-and-worktrees-management.md) and
[ADR-0006](adr/0006-sweep-merged-worktrees.md).

## init

```sh
wspace init [--local] [--host <host>] [--owner <owner>] [--dry-run] [<repo...>]
```

Writes a new `workspace.json` (schema v4) and creates `repos/` in an empty
directory. It fails if any manifest already exists.

## install

```sh
wspace install [<repo...>] [--parallel [--forks <N>]] [--force] [--dry-run]
  [--workspace <name>] [--tags <list>]
```

Clones missing repositories, or only the ones named. It warns that fresh clones
lack gitignored files and repository-specific setup.

- Clones run one at a time. `--parallel` runs four; `--forks 8` changes the
  limit, which must be a positive integer.
- Each pass finishes before child workspaces are discovered. Results stay in
  manifest order.
- A path that exists but is not a Git repository reports `PATH_BLOCKED` and does
  not stop other clones. `--force` clears it only if it is an empty directory or
  a tree of them. `--force --dry-run` shows `WOULD_CLEAR`.
- A checkout conflict found on a later pass exits `2`.
- If a parallel clone fails, active tasks finish and queued ones report
  `SKIPPED`.

## add

```sh
wspace add [<name>] [--local] [--url <url>] [--name <n>] [--as-workspace]
  [--create] [--visibility <public|private>] [--dry-run]
```

Appends an entry and keeps the rest of the manifest as it is. Use a shorthand
(`name` or `owner/name`) or `--url`. With `--url`, the name comes from the URL
unless you give one.

- `--create` (GitHub shorthand only) looks for the repository with
  `git ls-remote`, and creates a missing one with `gh`, private by default.
- `--dry-run` prints `WOULD_ADD`. With `--create`, it also runs `git ls-remote`
  and prints `WOULD_CREATE_REMOTE` for a missing repository, without `gh`.
- `--local` adds a checkout with no remote. Otherwise, clone it next with
  `wspace install <name>`.

## remove

```sh
wspace remove <repo> [--dry-run]
```

Deletes the matching entry. Local checkouts are never deleted.

## retire

```sh
wspace retire <repo> --to <org> [--dry-run] [-y]
```

Archives a GitHub.com repository, transfers it and removes its manifest entry.
To only change workspace membership, use `remove`. Sign in to `gh` with admin
rights on the source and creation rights in the destination.

```sh
wspace retire old-tool --to acme-archive --dry-run
wspace retire old-tool --to acme-archive
```

The dry run checks admin access, the destination and name availability, and
changes nothing. Review the source, destination and manifest path before you
answer `y`. The default is no.

**An agent or script needs a person's approval first.** Show them the dry run,
and pass `-y` or `--yes` only after they approve. All preflight checks still run.

- GitHub Pages URLs do not redirect.
- If GitHub refuses to transfer an archived repository, the CLI unarchives it and
  retries once.
- It verifies the destination and archive status before it writes the manifest.
- It warns if the old URL's redirect cannot be verified. Private repositories are
  checked with the authenticated GitHub API.
- The local checkout stays. Review and commit the manifest yourself.

If a step fails, the error says where the repository is, whether it is archived
and what to do next.

- If the transfer succeeded but a later step failed, don't run `retire` again.
  Check that the repository is archived, then run `wspace remove <repo>`.
- If the transfer failed or timed out, check both organizations before you retry.
  It may be archived already, or the transfer may be pending.

## path

```sh
wspace path <query> [--json] [--workspace <name>]
```

Prints one directory's absolute path: `cd "$(wspace path workspace-cli)"`.

1. A declared checkout (a directory with `.git`) named exactly `<query>`, at any
   depth, wins if there is only one.
1. Otherwise `<query>` matches any part of a directory name, ignoring case, up to
   two levels below the root. `.git` and `node_modules` are not searched.

No match, or several, exits `1`; several are listed on stderr. `--json` lists
every match, exact declared checkouts first, and exits `0` if there is one.
`--workspace <name>` searches only that sub-workspace; an unknown name exits `1`.

### Shell shortcuts

For folders you visit often, you can also save their paths in your shell.
These examples assume the [sub-workspace example](manifest.md#sub-workspaces) lives in `~/dev/acme`.
Adjust the paths to match your checkout. Use a short variable like `pw` for
a folder with a hyphen, such as `platform-workspace`.

**PowerShell** — Add to `$PROFILE`. Use `cd $root` or `cd $pw`.

```powershell
$root = Join-Path $HOME "dev/acme"
$pw = Join-Path $root "workspaces/platform-workspace"
```

**Bash or Zsh** — Add to `~/.bashrc` or `~/.zshrc`. Use `cd "$root"` or
`cd "$pw"`. For a Windows drive, use `/c/Users/...` in Git Bash or
`/mnt/c/Users/...` in WSL.

```bash
root="$HOME/dev/acme"
pw="$root/workspaces/platform-workspace"
```

**Fish** — Add to `~/.config/fish/config.fish`. Use `cd $root` or `cd $pw`.

```fish
set -g root "$HOME/dev/acme"
set -g pw "$root/workspaces/platform-workspace"
```

**Nushell** — Add to `config.nu`. Use `cd $env.ws_root` or `cd $env.ws_pw`.

```nu
$env.ws_root = ($env.HOME | path join dev acme)
$env.ws_pw = ($env.ws_root | path join workspaces platform-workspace)
```

**Command Prompt** — Run these macros in each new session. Type `root` or
`pw` to switch directories, even across drives.

```bat
doskey root=cd /d "%USERPROFILE%\dev\acme"
doskey pw=cd /d "%USERPROFILE%\dev\acme\workspaces\platform-workspace"
```

## validate

```sh
wspace validate [--strict] [--deps] [--json]
```

Checks the manifest without touching any repository.

- `--strict` exits `1` on a warning, such as an unknown field.
- `--deps` also audits the release-age delay in every checked-out repository.
  Findings exit `1`. A delayed first-party package fails CI on release day, or
  silently resolves to the previous version.

A first-party package is one in a scope that a checked-out repository publishes:
the `name` in its `jsr.json`, `deno.json` or non-private root `package.json`.

- **Deno** (`deno.json`): `minimumDependencyAge` is not `0`, and
  `minimumDependencyAge.exclude` lists each first-party import with its `npm:` or
  `jsr:` prefix.
- **Bun** (`bunfig.toml` and `package.json`): `minimumReleaseAge` is above `0`,
  and `minimumReleaseAgeExcludes` lists each first-party dependency by registry
  name: `@scope/name` (npm) or `@jsr/<scope>__<name>` (JSR). Bun does not match
  the import name. Repositories without `bunfig.toml` are not audited.

## workspaces

```sh
wspace workspaces [--json]
```

Lists sub-workspaces with their repository counts. `check`, `install` and
`update` accept `--workspace <name>` to work on one.
