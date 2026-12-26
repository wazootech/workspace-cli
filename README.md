<p align="center">
  <a href="https://docs.wazoo.dev">
    <img src="https://wazoo.dev/assets/wazoo.svg" alt="Wazoo Worlds" width="120" />
  </a>
  <br /><br />
  Git-native CLI for the Wazoo multi-repo workspace.
  <br /><br />
  <a href="https://www.npmjs.com/package/@wazootech/workspace"><img src="https://img.shields.io/npm/v/@wazootech/workspace" alt="npm" /></a>
  <a href="https://www.npmjs.com/package/@wazootech/workspace"><img src="https://img.shields.io/npm/dm/%40wazootech%2Fworkspace" alt="npm downloads" /></a>
  <a href="https://github.com/wazootech/workspace-cli"><img src="https://img.shields.io/badge/GitHub-black?logo=github" alt="GitHub" /></a>
  <a href="https://deepwiki.com/wazootech/workspace-cli"><img src="https://deepwiki.com/badge.svg" alt="Ask DeepWiki" /></a>
</p>

# wspace — Wazoo workspace CLI

- [@EthanThatOneKid](https://github.com/EthanThatOneKid) owns this repository.
  See [CODEOWNERS](.github/CODEOWNERS).
- Manage a multi-repo workspace without Git submodules using one
  `workspace.json` manifest.
- With Bun installed, run `bun install --frozen-lockfile --ignore-scripts && bun run ci`
  to install dependencies and run format, lint, type, and test checks. Run
  `bun run build` to compile the `wspace` binary. See [Development](#development).

## When to use wspace

Use `wspace` when a change spans repositories or you need to check the whole
workspace. Start with `wspace check --json` to find missing or dirty checkouts.
Run `wspace install` to clone missing repositories and `wspace update` to
refresh clean default branches. Use `git worktree add` to isolate feature work.

## Design principles

- Use Git commands and standard checkout directories. Define the workspace
  layout in `workspace.json`.
- Commands that write or move state (`update`,
  `install`, `add`, `remove`) refuse to touch dirty repositories, feature
  branches, missing repos, or unmanaged checkouts. `update` only fetches and
  fast-forwards clean default branches. It never resets, rebases, stashes, or
  rewrites history. In managed checkouts, `check` and `update` count untracked
  files even when Git hides them with `status.showUntrackedFiles=no`.
  When the workspace root is itself a git checkout, `update`
  treats it like any other clean default branch and `check` reports it as
  `(workspace root)`. The root's dirty probe ignores untracked files, so its own
  `repos/` and `worktrees/` contents never mark it dirty. Scoped runs
  (`--workspace <name>` or `--tags <list>`) leave the root out entirely.
- Use `check --json` for structured results. The default output is plain text.
- `wspace check` exits `0` when the workspace is clean and `1` when any
  repository is dirty, diverged, missing, or otherwise out of sync.
  `FEATURE_CLEAN` and `UNMANAGED` stray warnings also exit `0`.
  `wspace check --strict` treats every stray as a failure.
- A remote checkout on its default branch is `CLEAN` when the working tree is clean
  and the branch matches its upstream. A local commit changes `DIRTY` to
  `DIVERGED` (`N ahead, 0 behind`), and the check still exits `1`. To get back to
  `CLEAN`, push and merge the work into the remote default branch, then run
  `wspace update`. Work on a feature branch in a linked worktree. A clean
  feature branch reports `FEATURE_CLEAN` even before you push it. After the PR
  merges, run `wspace sweep` to remove the merged worktree.

## How it works

```mermaid
flowchart TB
  manifest["workspace.json<br/>the manifest"] -->|declares what belongs| wspace(["wspace"])
  remotes[("Git remotes")] -->|source of clones and updates| wspace
  wspace -->|install, update, check| checkouts["Managed checkouts<br/>repos/ and workspaces/"]
  checkouts -->|git worktree add| trees["Linked worktrees<br/>feature work"]
  trees -->|wspace sweep, after merge| gone(["Removed"])
```

`workspaces/` applies when the manifest sets `workspacesDirectory`; otherwise
sub-workspaces are checked out under `repos/`. You create worktrees with plain
`git`, and `wspace sweep` cleans them up after their branches merge.

## Commands

`check` and `update` work on up to eight repositories at a time and report them
in manifest order.

- `wspace check` — read-only baseline check. Reports `CLEAN`, `DIRTY`,
  `FEATURE_CLEAN`, `DIVERGED`, `UNKNOWN`, `MISSING`, and `UNMANAGED` states.
  `UNMANAGED` rows are strays: non-git directories, files, and unmanaged
  checkouts under the repositories or workspaces directory, plus git checkouts
  dropped at the workspace root (named `(stray) <name>`; a name matching a
  declared repo is tagged as its duplicate). When the workspace root directory
  is itself a git checkout, it is reported first as `(workspace root)` and
  non-clean states fail the check. Untracked files at the root never count as
  dirty, and `--workspace <name>` checks only the named sub-workspace. A
  checkout whose `git status` fails is reported as `ERROR` with git's message,
  and `update` leaves it alone (`INVALID`). So is one whose `.git` directory git
  does not accept (for example with `HEAD` missing), where git would otherwise
  answer for an enclosing repository; `sweep` removes nothing for it.
- `wspace init [--local] [--host <host>] [--owner <owner>] [--dry-run] [<repo...>]` —
  one-time scaffold for an empty directory: writes a fresh `workspace.json`
  (schema v4) with optional host/owner and seeded shorthand entries, and creates
  the standard `repos/` directory. Fails closed if any manifest already exists.
- `wspace install [<repo...>] [--parallel [--forks <N>]]` — clone missing repositories from the manifest
  (or only a specified subset of repos). Prints a warning that fresh clones lack
  gitignored files and repo-specific setup. A path that exists but is not a Git
  repository reports `PATH_BLOCKED`; `--force` clears it first, but only when it
  is an empty directory (or a tree of empty directories). `--force --dry-run`
  previews with `WOULD_CLEAR`.
  By default, clones run one at a time. Use `wspace install --parallel` for up
  to four at once. Set a different limit with `wspace install --parallel --forks 8`.
  The limit must be a positive integer. Each pass finishes before child
  workspaces are discovered. Results stay in manifest order.
  A blocked path does not stop other clones. In either mode, a checkout
  conflict discovered on a later pass exits with code 2.
  If a parallel clone fails, active tasks finish and queued entries report
  `SKIPPED`. Use `--dry-run` to preview all selected entries without cloning.
- `wspace add [<name>] [--local] [--url <url>] [--name <n>] [--as-workspace] [--create]
[--visibility <public|private>] [--dry-run]`
  — append an entry to the manifest: a bare or `owner/name` shorthand string, or
  an object entry via `--url` (name defaults to the URL basename, overridable
  with `--name` or a positional name). Edits are surgical and preserve existing
  manifest content. For GitHub shorthand entries, `--create` checks for the
  repository with `git ls-remote` and uses `gh` to create it if missing (private
  by default). `--dry-run` prints `WOULD_ADD` without writing the manifest.
  With `--create`, the preview still runs `git ls-remote` and prints
  `WOULD_CREATE_REMOTE` for a missing repository without calling `gh`.
  Use `--local` for a checkout without a remote. For remote entries, run
  `wspace install <name>` to clone the repository.
- `wspace remove <repo> [--dry-run]` — delete the entry whose effective name
  matches. Surgical edit; local checkouts are never deleted.
- `wspace retire <repo> --to <org> [--dry-run] [-y]` — archive a GitHub.com
  repository, transfer ownership and remove its manifest entry.
  See [Retiring a repository](#retiring-a-repository).
- `wspace path <query> [--json] [--workspace <name>]` — print one directory's absolute path, for
  `cd "$(wspace path workspace-cli)"`. Use `--workspace` to search only the named
  sub-workspace. An unknown workspace exits `1`. When exactly one checkout that the
  manifest declares, as a repository or a sub-workspace (at any depth), is named
  exactly `<query>`, it wins over every other match, such as a worktree folder of
  the same name. A checkout is a directory with a `.git` entry. Otherwise
  `<query>` is matched, ignoring case, against any part of the directory names up
  to two levels below the workspace root (`.git` and `node_modules` are not
  searched), and it must match only one. Several matches, including two declared
  checkouts with that name in different sub-workspaces, list the candidates on
  stderr and exit `1`, as does no match. `--json` never narrows the answer: it
  lists every match, declared checkouts named `<query>` first, and exits `0` if
  there is at least one.
- `wspace update` — fetch remotes and fast-forward only clean default branches,
  including the workspace root's own checkout when it is a git repository.
  A clean checkout with a detached HEAD reports `SKIP_FEATURE` with the detail
  `detached HEAD` and is skipped before fetching, including in dry runs.
  The command compares with and merges only `refs/remotes/origin/<default>`, never a local
  branch or tag called `origin/<default>`. Untracked workspace content (`repos/`, `worktrees/`) does not mark the root
  dirty. `--workspace <name>` updates only the named sub-workspace and leaves
  the root out.
- `wspace sweep [--dry-run] [--json] [--delete-remote] [--force] [--strict] [--offline]`
  — remove every linked worktree whose branch is already merged, workspace-wide,
  including the workspace root's own worktrees. Worktrees are discovered from
  `git worktree list`, so no on-disk location convention is imposed (see
  ADR-0005). Nothing is deleted until the branch is shown to have done work and
  that work is shown to be merged. Offline, the merge shows as a tip already in
  the default branch (fast-forward or merge commit) or as tree equality, which
  covers rebase merges that `git branch -d` refuses. A new branch
  passes those too, so the reflog must also show that the branch wrote its tip
  (with the reflog disabled or expired, commits beyond the default branch count
  instead). Whatever that cannot prove (squash merges leave the default branch
  moved on) is put to `gh`: was a PR from this branch merged into the default
  branch with a head equal to the branch tip or, for a branch ahead of it, with
  the same tree? Pass `--offline` to skip the `gh` check. If the lookup fails,
  the row keeps its offline verdict and includes the GitHub error in `detail`.
  `SKIP_NO_WORK` is a branch that has not moved since it was
  created, whose commits change no files, or whose tip nothing shows it wrote: a
  new worktree, one reset or fast-forwarded to the default branch, and, offline,
  a fast-forward or merge-commit branch whose reflog is disabled or expired.
  `SKIP_LOCKED` is a locked worktree, and `SKIP_UNREADABLE` one whose
  cleanliness git cannot tell, such as a broken index, a missing directory or a
  directory it cannot open. `SKIP_NESTED_REPO` is a worktree that holds another
  Git repository, even in an ignored folder such as `repos/`, and names it. Move
  or delete that repository first. On Windows, `SKIP_OUTSIDE_LINK` is one with a
  junction (or absolute link) to a directory outside it, because Git for Windows
  empties the directory a junction points to. Refusals (`SKIP_NOT_MERGED`, `SKIP_NO_WORK`,
  `SKIP_DIRTY`, `SKIP_LOCKED`, `SKIP_UNREADABLE`, `SKIP_NESTED_REPO`,
  `SKIP_OUTSIDE_LINK`, `SKIP_LOCAL`, `SKIP_DETACHED`,
  `SKIP_DEFAULT`, `SKIP_MOVED`, `SKIP_REMOTE_UNPROVEN`) are reported rather than
  fatal, so the exit code is non-zero only when a mutation actually broke;
  `--strict` promotes refusals too. `--force` overrides the merge-proof and
  clean-tree gates, including `SKIP_NO_WORK`, but never a lock, a local entry, a nested
  repository or an outside link. Submodules are the exception: `--force` deletes
  them with any unpushed commits and uncommitted work. A worktree
  without its own `.git` entry is `SKIP_UNREADABLE` even with `--force`,
  because git may report the enclosing repository's status. A directory is
  purged only after git began removing it and could not finish; when git refuses,
  the row is `FAILED` and nothing is deleted. A sweep deletes only the commit it
  judged, with or without `--force`: a worktree that gained a commit or switched
  branch meanwhile is `SKIP_MOVED`, and a branch is kept (`FAILED`) if it moved
  after its worktree was removed, or is checked out, being rebased or being
  bisected elsewhere. Remote branches are kept unless `--delete-remote` is
  passed. Then only a branch is deleted, never a tag, and only while it holds the
  judged commit or the head of the merged PR; otherwise the row is
  `SKIP_REMOTE_UNPROVEN`. Fast-forwards are left to `wspace update`, so the usual
  pairing is `wspace sweep && wspace update`. `--dry-run` judges up to eight
  repositories at once; a real run takes them one at a time. See ADR-0006.
- `wspace validate [--strict] [--deps] [--json]` — validate the manifest without
  touching any repository. With `--strict`, exit `1` when there are warnings,
  such as an unknown field. With `--deps`, also audit the release-age delay in every
  checked-out repo. A first-party package is one in a scope some
  checked-out repo publishes: the `name` in its `jsr.json` or `deno.json`, or in
  its root `package.json` when that is not `private`.
  - Deno (`deno.json`): a repo that imports a first-party package must list it
    in `minimumDependencyAge.exclude` with its prefix (`npm:@scope/name` or
    `jsr:@scope/name`), and `minimumDependencyAge` must not be `0`.
  - Bun (`bunfig.toml` with `package.json`): `minimumReleaseAge` must be set
    above `0`, and each first-party dependency must be in
    `minimumReleaseAgeExcludes` under its registry name: `@scope/name` on npm,
    `@jsr/<scope>__<name>` on JSR (Bun does not match the import name). Repos
    without a `bunfig.toml` are not audited.

  Exits 1 on findings. A delayed first-party package fails CI on release day or
  silently resolves to the previous version.

- `wspace workspaces [--json]` — list discovered sub-workspaces with repo
  counts. `check`, `install`, and `update` accept `--workspace <name>` to scope
  the command to one sub-workspace.

## Retiring a repository

Use `remove` to change workspace membership alone. Use `retire` only when
the destination organization should own the archived repository. Sign in
with `gh` using an account with source admin and destination creation rights.

```sh
wspace retire old-tool --to acme-archive --dry-run
wspace retire old-tool --to acme-archive
```

The dry run checks admin access, the destination organization and name
availability. It makes no changes. Review the source, destination and manifest
path before answering `y`. The default is no.

An agent or script needs a person's approval first: show a person the dry run,
and pass `-y` or `--yes` only after they approve. The flag skips the prompt. All
preflight checks still run.

GitHub Pages URLs do not redirect. If GitHub refuses an archived transfer,
the CLI temporarily unarchives the repository and retries once. It verifies
the destination and archive status before writing the manifest. It checks
the old URL and warns if the redirect cannot be verified. Private repositories
use the authenticated GitHub API for this check.

The repository is archived before it is transferred. If a step fails, the error
says where the repository is, whether it is archived, and what to do next. When
the transfer succeeded but a later step failed, don't run `retire` again: check
that the repository is archived, then run `wspace remove <repo>`.

The local checkout stays on disk. Review and commit the manifest separately.
If a transfer fails or times out, check both organizations before retrying.
The repository may already be archived or the transfer may still be pending.

## Repository tags

Add `tags` to an object entry in `repositories` or `workspaces` to group
checkouts. Shorthand entries have no tags.

```json
{
  "schemaVersion": 4,
  "repositories": [
    { "name": "api", "owner": "acme", "tags": ["backend", "memory"] },
    { "name": "worker", "owner": "acme", "tags": ["backend"] }
  ]
}
```

Use `--tags` with `check`, `install`, `update`, or `sweep`. A checkout must
match every tag. Separate tags with commas or repeat the flag.

```sh
wspace check --tags backend --json
wspace update --tags backend,memory --dry-run
```

The first command checks both repositories and includes their tags in the
JSON output. The second previews an update for `api` alone.

Tags are case-sensitive. A tag cannot be blank or contain a comma.
Combine `--tags` with `--workspace <name>` to narrow the selection further.
A workspace's tags apply only to its own checkout. Install the workspace
first so its child manifest is available. Tag filters exclude the workspace
root and unmanaged checkouts.

## Sub-workspaces

A manifest keeps ordinary repositories and workspace repositories in separate
arrays. Workspace checkouts live in `workspacesDirectory` when it is set;
otherwise they share `repositoriesDir` with ordinary repositories. Both arrays
accept the same shorthand and object entry forms. A `workspaces` entry lives
at `<workspacesDirectory>/<name>` (or `<repositoriesDir>/<name>` when unset) and
must contain a valid `workspace.json` manifest. Child repository checkouts use
that manifest's `repositoriesDir`, which defaults to `repos/`.

```json
{
  "schemaVersion": 4,
  "repositoriesDir": "repos",
  "owner": "acme",
  "workspacesDirectory": "workspaces",
  "repositories": ["shared-reference"],
  "workspaces": ["platform-workspace"]
}
```

Schema v4 accepts `repositoriesDir` as an optional alias for
`repositoriesDirectory`. If both keys are set, `repositoriesDir` takes
precedence. If neither is set, checkouts go under `repos`.

To manage checkouts without a remote, use `--local` with `init` or `add`.

```sh
wspace init --local notes
git init repos/notes
git init repos/tools
wspace add tools --local
wspace check
```

Each entry looks like `{ "name": "notes", "local": true }`. It uses the
configured checkout directory and ignores the workspace owner. Omit
`url`, `owner` and `host` on the entry. Names must still be unique.

`check` reports a local checkout as `CLEAN` if it has no uncommitted changes.
Untracked files count as changes. A missing checkout is
`MISSING`: restore it manually, because there is no remote to clone from.
`install` still installs everything else, child workspaces included, and then
exits `1`, as `check` does. `update` skips local entries. `sweep` never removes
one, even with `--force`: a local entry that is a linked worktree of another
repository reports `SKIP_LOCAL`.

Shorthand rules: `owner/name` overrides the top-level `owner` per entry; exactly
one slash is allowed; and `url` and `owner` are mutually exclusive on object
entries.

Add an optional `description` string to an object in `repositories` or
`workspaces` to explain its purpose. `wspace check` shows it in the status
table and includes it in `--json` output.

Use `wspace add --as-workspace` to add a workspace entry. `install` and `check`
verify that declared workspace repositories contain a valid child manifest, and
commands report ordinary repositories and workspace repositories without
collisions.

`wspace install` clones all missing entries from both arrays. A declared
workspace is validated as a Git repository containing `workspace.json`.
`--workspace <name>` scopes operations to repositories owned by that child
workspace. Names must be unique across both arrays in each manifest.

### Shell shortcuts

Use `cd "$(wspace path workspace-cli)"` to jump to a checkout by name.
For folders you visit often, you can also save their paths in your shell.
These examples assume the manifest above lives in `~/dev/acme`.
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

## Local names and collisions

An ordinary repository's local checkout directory is always
`<repositoriesDir>/<name>`; a workspace repository's is
`<workspacesDirectory>/<name>` when configured, otherwise
`<repositoriesDir>/<name>`. `name` is the post-expansion label: ownership and
hosts live in URLs, never in paths. Names therefore cannot contain slashes,
backslashes, or path traversal. Two entries conflict only when they resolve to
the same checkout path — including a shorthand colliding with another entry's
expanded name within one workspace. The same name may appear in different
workspaces because each workspace's checkouts live in its own directory
(`./workspaces/wazootech/repos/memory` and `./repos/memory` can coexist).

To check out a repository under a different label than its shorthand name, write
the explicit form with your chosen label as `name`:

```json
{
  "name": "wazootech__memsdk",
  "url": "https://github.com/wazootech/memsdk.git"
}
```

The aliased copy is an ordinary explicit-url entry.

Manifest discovery has been simplified to `workspace.json` only. The
`wspace.json` and `repos.json` filename fallbacks and `.yaml` / `.yml` format
support have been removed. Migrate by renaming your manifest file to
`workspace.json` and converting any YAML manifests to JSON. The CLI auto-detects
the manifest by walking up from the current directory (like
`git rev-parse --show-toplevel`). Pass `--manifest <path>` to override
auto-detection.

The manifest's JSON Schema is
[`schema/manifest.schema.json`](schema/manifest.schema.json), served at
<https://wspace.wazoo.dev/schema.json> for editors:

```json
{ "$schema": "https://wspace.wazoo.dev/schema.json", "schemaVersion": 4 }
```

`wspace` checks manifests with this same schema. Every command warns on stderr
about a field the schema doesn't have, which is ignored, and suggests the
closest known one. To make that a failure in CI, use `wspace validate --strict`.

The old address, `https://wazootech.github.io/workspace-cli/schema.json`, still
serves a copy, and every other path there redirects to `wspace.wazoo.dev`.

## Install

With Node.js 22 or newer:

```sh
npm install -g @wazootech/workspace
```

With Bun or Deno:

```sh
bun add -g @wazootech/workspace
deno install -g -A --name wspace npm:@wazootech/workspace
```

To run it once without installing, use any of these:

```sh
npx @wazootech/workspace check
bunx @wazootech/workspace check
deno run -A npm:@wazootech/workspace check
```

Use the full package name. The `wspace` package on npm is an unrelated tool by
someone else, so don't run `npx wspace` unless this package is installed.

For 24 hours after a release, Deno installs the version before it, or fails if
there is none. Add `--minimum-dependency-age=0` to the command to get the new one.

With Deno, `-A` grants the permissions `wspace` needs. To grant less, use
`--allow-read --allow-write --allow-env --allow-run=git,gh,robocopy,rmdir,rm`.
On Windows, `wspace` reads local repository state by starting Git for Windows'
`git.exe` directly (`<git>\mingw64\bin\git.exe`), skipping the launcher on
`PATH`. A restricted `--allow-run` list can add that path; without it `wspace`
uses `git`, which is slower.

### Standalone binaries

After each new npm publish, the release workflow builds standalone binaries.
Download a binary and its SHA-256 checksum from
[GitHub Releases](https://github.com/wazootech/workspace-cli/releases).
You need Git to manage repositories. The binary runs without a JavaScript runtime.

On Linux (glibc) or macOS, choose your asset:

| Platform | x64                | ARM64                |
| -------- | ------------------ | -------------------- |
| Linux    | `wspace-linux-x64` | `wspace-linux-arm64` |
| macOS    | `wspace-macos-x64` | `wspace-macos-arm64` |

With the GitHub CLI, replace the asset name below with yours:

```sh
asset=wspace-linux-x64
gh release download -R wazootech/workspace-cli -p "$asset" -p "$asset.sha256" &&
  shasum -a 256 -c "$asset.sha256" &&
  install -m 755 "$asset" /usr/local/bin/wspace
```

Choose a writable directory on your `PATH` if you cannot write to `/usr/local/bin`.

On Windows x64, run in PowerShell from a directory on your `PATH`:

```powershell
$asset = "wspace-windows-x64.exe"
gh release download -R wazootech/workspace-cli -p $asset -p "$asset.sha256"
if ($LASTEXITCODE) { throw "Download failed" }
if ((Get-FileHash $asset).Hash -ne (Get-Content "$asset.sha256").Split(" ")[0]) {
  throw "Checksum mismatch"
}
Rename-Item $asset wspace.exe
```

To pin a version, pass its tag after `gh release download`.

To build from source with Bun:

```sh
bun run build
```

### Moving from JSR

Versions up to 0.8.4 were published on JSR as `@wazoo/workspace`. They still
install, but new versions are only on npm. If you installed it with Deno,
replace it under the same name. The `/cli` at the end of the old command is no
longer needed:

```sh
deno install -g -A -f --name wspace npm:@wazootech/workspace
```

## Development

```sh
bun install --frozen-lockfile --ignore-scripts
bun run ci
```

Runs `bun fmt --check`, Oxlint, `lint:imports`, `bun check` and `bun test`
(includes integration tests against real local git repositories).

`bun run check:package` builds the npm package, installs it into an empty
project, and uses it on Node, Bun and Deno. It needs all three. To release,
change `version` in `package.json`; merging that to `main` publishes it.

## Docs

- [ADR-0002: Conservative update policy](docs/adr/0002-conservative-update-policy.md)
- [ADR-0004: The wspace command name](docs/adr/0004-wspace-command-name.md)
- [ADR-0008: Publish on npm](docs/adr/0008-publish-on-npm.md)
