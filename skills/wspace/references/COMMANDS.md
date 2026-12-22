# wspace command reference

The `wspace` CLI manages a multi-repo Wazoo workspace without Git submodules. It
keeps the working rules in one place and enforces them from the terminal.

Run any command from anywhere inside the workspace. The CLI auto-detects the
manifest by walking up from the current directory (like
`git rev-parse --show-toplevel`). Discovery checks the base name `workspace`
against the extension `.json`. Pass `--manifest <path>` to override
auto-detection.

## Design principles

- **Thin over custom.** Prefer plain `git` porcelain/plumbing and well-known
  directory conventions over bespoke state files.
- **Provider-agnostic.** Manifest URLs are passed directly to `git clone`; any
  Git host works (GitHub, GitLab, Bitbucket, SourceHut, Gitea, SSH remotes).
  Shorthand expansion defaults to `github.com` and is retargetable via the
  `host` key.
- **Conservative mutation.** Commands that write or move state (`update`,
  `install`, `add`, `remove`) refuse to touch dirty repositories, feature
  branches, missing repos, and unmanaged checkouts. `update` only fetches and
  fast-forwards clean default branches; it never resets, rebases, stashes, or
  rewrites history. When the workspace root directory is itself a git checkout,
  it is treated like any other repository under the same policy (`update`
  fast-forwards a clean root; `check` reports it as `(workspace root)`).
- **Machine-readable output.** `check --json` emits structured results for
  tools; plain output is for humans.
- **Exit code contract.** `wspace check` exits `0` when the workspace is clean
  and `1` when any repository is dirty, diverged, missing, or not in sync.

## Manifest schema

Schema version 4 keeps ordinary repositories and workspace repositories in
separate arrays, `repositories[]` and `workspaces[]`, with the same two entry
forms in either:

1. **Shorthand** `"repo"`, `"owner/repo"`, or `{ "name", "owner" }` — expands
   against the manifest's `host` (default `github.com`) and top-level `owner` to
   `https://<host>/<owner>/<name>.git`.
2. **Object** `{ "name", "url" }` — a plain repository for any Git host. `url`
   and `owner` are mutually exclusive on object entries.

A `workspaces[]` entry must be a Git repository containing a valid
`workspace.json` child manifest. Workspace checkouts live under
`workspacesDirectory` when set, otherwise under `repositoriesDir`; the child
manifest's repositories resolve against that child's own `repos/` directory. Use
`wspace add --as-workspace` to write a `workspaces[]` entry.

Unknown keys are ignored by the loader (v3 leftovers such as entry-level `path`,
`groups`, `localFiles`, and `manifest` fall through silently). The only removed
key that errors is `vaultDirectory`.

## Local names

A repository checks out at `<repositoriesDir>/<name>`, where `name` is the
post-expansion label: ownership lives in URLs, never in paths. Names reject
slashes, backslashes, and traversal. Within one manifest, names must be unique
across `repositories[]` and `workspaces[]`, even when the directories differ;
across workspaces the same name is allowed because each checks out under its own
directory. The only conflict is when two entries resolve to the same checkout
path. To use a different local label than the shorthand name, write the explicit
form with your chosen `name` plus a full `url`. Child manifests are
self-contained: their own `host` and `owner` apply, and they re-root their own
directory defaults.

## Commands

| Command                                                                                                                 | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| :---------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `wspace check [--json] [--workspace <name>] [--strict]`                                                                 | Read-only baseline check. Reports `CLEAN`, `DIRTY`, `FEATURE_CLEAN`, `DIVERGED`, `UNKNOWN`, `MISSING`, `UNMANAGED` states. Strays (non-git directories, files, unmanaged checkouts under the repositories or workspaces directory, and git checkouts at the workspace root) are `UNMANAGED` warning rows that keep the exit code at `0`; `--strict` makes them fail. A git workspace root is reported first as `(workspace root)`; untracked files there never count as dirty. Omitted when scoped with `--workspace`.                                                                                                                                                                                                                                                                                                                                                                                                       |
| `wspace init [--local] [--host <host>] [--owner <owner>] [--dry-run] [<repo...>]`                                       | One-time scaffold for an empty directory: writes a fresh `workspace.json` (schema v4) with optional host/owner and seeded shorthand entries (`--local` seeds local ones), and creates the standard `repos/` directory. Fails closed if any manifest already exists.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `wspace install [<repo...>] [--parallel [--forks <N>]] [--json] [--workspace <name>] [--dry-run] [--force]`             | Clone missing repos, converging in one invocation: each pass re-resolves the tree, so newly detected sub-workspaces bootstrap without reruns. Scoped targets stay single-pass. Clones run sequentially by default. `--parallel` runs up to four at once. Use `--parallel --forks <N>` for another positive limit. `--force` first clears an empty placeholder dir blocking a clone (never files, symlinks, or checkouts). Fresh clones lack gitignored files and repo setup. Warns with an `UNMANAGED` row when a target already exists as a duplicate git checkout at the workspace root. `i` is an alias.                                                                                                                                                                                                                                                                                                                  |
| `wspace add [<name>] [--local] [--url <url>] [--name <n>] [--as-workspace] [--create] [--visibility <public\|private>]` | Append a manifest entry: shorthand string, or object via `--url`. `--local` writes `{ "name", "local": true }` for a checkout without a remote. `--as-workspace` places the entry in the `workspaces[]` array. Surgical edit (comments preserved). For GitHub shorthand, `--create` checks with `git ls-remote` and creates a missing repository with `gh` (default private). `--create --dry-run` still checks the remote and previews creation if needed, without calling `gh` or writing the manifest. Run `install` afterwards to clone.                                                                                                                                                                                                                                                                                                                                                                                 |
| `wspace remove <repo> [--dry-run]`                                                                                      | Delete the manifest entry by effective name. Surgical edit; local checkouts are never deleted.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `wspace path <query> [--json]`                                                                                          | Fuzzy-find a workspace directory. Use in command substitution: `cd "$(wspace path workspace-cli)"`. The one declared checkout (repo or sub-workspace) named exactly `<query>` wins over other matches; otherwise the query must match one directory, or candidates go to stderr and it exits `1`. `--json` lists every match, declared checkouts first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `wspace update [--json] [--workspace <name>] [--dry-run]`                                                               | Fetch remotes and fast-forward only clean default branches, including the workspace root's own checkout when it is a git repository (reported first; untracked workspace content never marks it dirty). Omitted when scoped with `--workspace`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `wspace sweep [--dry-run] [--json] [--delete-remote] [--force] [--strict] [--workspace <name>]`                         | Remove every linked worktree whose branch is already merged, workspace-wide (including the root's own worktrees). Discovery is via `git worktree list`, not paths, so no location convention is imposed. Deletes only a branch with work proven merged (offline or through `gh`); new, reset or empty branches are kept (`SKIP_NO_WORK`) unless forced. Refusals are reported, not fatal: non-zero only on `FAILED`, or on any `SKIP_*` with `--strict`. `--force` overrides the merge-proof and clean-tree gates, but never deletes later commits (`SKIP_MOVED`), a local entry (`SKIP_LOCAL`) or another Git repository inside it (`SKIP_NESTED_REPO`). Submodules are the exception: `--force` deletes them with any unpushed work. Remote branches survive without `--delete-remote`; with it, only a branch (never a tag) at the judged commit or merged PR head is deleted, else `SKIP_REMOTE_UNPROVEN`. See ADR-0006. |
| `wspace workspaces [--json]`                                                                                            | List discovered sub-workspaces with repo counts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `wspace validate`                                                                                                       | Validate the manifest without touching any repository.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

All paths resolve relative to the directory containing the manifest. When
running raw git, use the absolute `"$PWD/..."` form (e.g.
`git -C repos/<repo> worktree add "$PWD/worktrees/<repo>/<feature>" -b <feature>`)
so paths anchor to the workspace root regardless of the current directory.

## Check status values

`wspace check` classifies each repository:

| State           | Meaning                                                                                                               |
| :-------------- | :-------------------------------------------------------------------------------------------------------------------- |
| `CLEAN`         | On the default branch with no uncommitted changes.                                                                    |
| `DIRTY`         | Uncommitted changes in the checkout.                                                                                  |
| `FEATURE_CLEAN` | On a clean feature branch (not the default branch). Informational; `update` skips these.                              |
| `DIVERGED`      | Local default branch has diverged from `origin`.                                                                      |
| `UNKNOWN`       | State could not be determined.                                                                                        |
| `MISSING`       | Expected repository path is not a clone.                                                                              |
| `UNMANAGED`     | On disk but declared by no manifest: a stray checkout, directory, or file. A warning (exit `0`); `--strict` fails it. |

If `wspace check` exits `1` — or reports any state other than `CLEAN` or
`FEATURE_CLEAN` — halt and request user resolution before applying multi-repo
edits.

A `FEATURE_CLEAN` checkout can be fully landed upstream (squash merges detach
branch commits); run the root AGENTS.md **Upstream verification** tip diff
before treating its content as stranded.

## Common pitfalls

- **`PATH_BLOCKED` or `INVALID` during `install`**: An existing path occupies
  the expected repository location but is not a Git repository — including a
  destination that is a symbolic link not pointing at a Git checkout.
  `wspace install` fails closed without touching it. If the path is only an
  empty placeholder directory (or a tree of empty directories), run
  `wspace install --force [<repo>]` — preview with `--force --dry-run`, which
  reports `WOULD_CLEAR`. `--force` never removes a file, a symbolic link, a
  directory holding any file, or a valid checkout; those stay `PATH_BLOCKED`
  with the reason, and you remove or relocate them manually.
