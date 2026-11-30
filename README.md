<p align="center">
  <a href="https://docs.wazoo.dev">
    <img src="https://wazoo.dev/assets/wazoo.svg" alt="Wazoo Worlds" width="120" />
  </a>
  <br /><br />
  <em>Git-native CLI for the Wazoo multi-repo workspace.</em>
  <br /><br />
  <a href="https://jsr.io/@wazoo/workspace"><img src="https://jsr.io/badges/@wazoo/workspace" alt="JSR" /></a>
  <a href="https://jsr.io/@wazoo/workspace/score"><img src="https://jsr.io/badges/@wazoo/workspace/score" alt="JSR Score" /></a>
  <a href="https://github.com/wazootech/workspace-cli"><img src="https://img.shields.io/badge/GitHub-black?logo=github" alt="GitHub" /></a>
  <a href="https://deepwiki.com/wazootech/workspace-cli"><img src="https://deepwiki.com/badge.svg" alt="Ask DeepWiki" /></a>
</p>

# wspace — Wazoo workspace CLI

- **Owner:** [@EthanThatOneKid](https://github.com/EthanThatOneKid) (see
  [`.github/CODEOWNERS`](.github/CODEOWNERS)).
- **Purpose:** manage a multi-repo Wazoo workspace from one `workspace.json`
  manifest.
- **Set up, build, test:** with Bun installed, run
  `bun install --frozen-lockfile --ignore-scripts && bun run ci`; it formats,
  lints, type-checks, and tests against the frozen lockfile. See
  [Development](#development). `bun run build` compiles the `wspace` binary.

## Goal

`wspace` is a small, git-native CLI that manages a multi-repo Wazoo workspace
without Git submodules. It keeps the working rules in one place and makes them
enforceable from the terminal.

Design principles:

- **Thin over custom.** Prefer plain `git` porcelain/plumbing and well-known
  directory conventions over bespoke state files. The workspace layout is
  encoded in a single `workspace.json` manifest.
- **Conservative mutation.** Commands that write or move state (`update`,
  `install`, `add`, `remove`) refuse to touch dirty repositories, feature
  branches, missing repos, or unmanaged checkouts. `update` only fetches and
  fast-forwards clean default branches; it never resets, rebases, stashes, or
  rewrites history. When the workspace root is itself a git checkout, `update`
  treats it like any other clean default branch and `check` reports it as
  `(workspace root)`. The root's dirty probe ignores untracked files, so its own
  `repos/` and `worktrees/` contents never mark it dirty. Scoped runs
  (`--workspace <name>`) leave the root out entirely.
- **Machine-readable output.** `check --json` emits structured results for
  tools; plain output is for humans.
- **Exit code contract.** `wspace check` exits `0` when the workspace is clean
  and `1` when any repository is dirty, diverged, missing, or otherwise not in
  sync. `FEATURE_CLEAN` and `UNMANAGED` stray warnings also exit `0`;
  `wspace check --strict` promotes every stray to a failure.
- **Committing does not make a default branch `CLEAN`.** A clean checkout on its
  default branch is `CLEAN` only when it matches its upstream. Committing there
  trades `DIRTY` for `DIVERGED` (`N ahead, 0 behind`) and the check still exits
  `1`; the repo reads `CLEAN` again only after the commit reaches the default
  branch on the remote (push, merge, then `wspace update`). Do the work on a
  feature branch or worktree instead: a clean non-default branch reports
  `FEATURE_CLEAN` whether or not it is pushed. After the PR merges, run
  `wspace sweep` to remove the merged worktree.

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
  and `update` leaves it alone (`INVALID`).
- `wspace init [--host <host>] [--owner <owner>] [<repo...>]` — one-time
  scaffold for an empty directory: writes a fresh `workspace.json` (schema v4)
  with optional host/owner and seeded shorthand entries, and creates the
  standard `repos/` directory. Fails closed if any manifest already exists.
- `wspace install [<repo...>]` — clone missing repositories from the manifest
  (or only a specified subset of repos). Prints a warning that fresh clones lack
  gitignored files and repo-specific setup. A path that exists but is not a Git
  repository reports `PATH_BLOCKED`; `--force` clears it first, but only when it
  is an empty directory (or a tree of empty directories). `--force --dry-run`
  previews with `WOULD_CLEAR`.
- `wspace add [<name>] [--url <url>] [--name <n>] [--as-workspace] [--create]
[--visibility <public|private>]`
  — append an entry to the manifest: a bare or `owner/name` shorthand string, or
  an object entry via `--url` (name defaults to the URL basename, overridable
  with `--name` or a positional name). Edits are surgical and preserve existing
  manifest content. GitHub shorthand entries are probed with `gh`; pass
  `--create` to create a missing repository first (default private). Nothing is
  cloned; run `wspace install <name>` afterwards.
- `wspace remove <repo>` — delete the entry whose effective name matches.
  Surgical edit; local checkouts are never deleted.
- `wspace path <query> [--json]` — print one directory's absolute path, for
  `cd "$(wspace path workspace-cli)"`. When exactly one checkout that the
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
  Untracked workspace content (`repos/`, `worktrees/`) does not mark the root
  dirty. `--workspace <name>` updates only the named sub-workspace and leaves
  the root out.
- `wspace sweep [--dry-run] [--json] [--delete-remote] [--force] [--strict] [--offline]`
  — remove every linked worktree whose branch is already merged, workspace-wide,
  including the workspace root's own worktrees. Worktrees are discovered from
  `git worktree list`, so no on-disk location convention is imposed (see
  ADR-0005). Nothing is deleted until the merge is proven: offline, by tree
  equality, an empty diff, or ancestry, which covers rebase merges that
  `git branch -d` refuses; and, for branches those cannot prove (squash merges
  leave the default branch moved on), by asking `gh` whether the branch's PR was
  merged into the default branch with a head equal to the branch tip or whose
  tree equals the branch tree. Pass `--offline` to skip the `gh` check; a
  missing or failing `gh` leaves the offline result unchanged. Whatever cannot
  be established keeps the worktree: one that is locked (`SKIP_LOCKED`), or
  whose cleanliness git cannot tell, such as a broken index, a missing directory
  or a directory it cannot open (`SKIP_UNREADABLE`). Refusals
  (`SKIP_NOT_MERGED`, `SKIP_DIRTY`, `SKIP_LOCKED`, `SKIP_UNREADABLE`,
  `SKIP_DETACHED`, `SKIP_DEFAULT`) are reported rather than fatal, so the exit
  code is non-zero only when a mutation actually broke; `--strict` promotes
  refusals too. `--force` overrides the merge-proof and clean-tree gates, never
  a lock. A directory is purged only after git began removing it and could not
  finish; when git refuses, the row is `FAILED` and nothing is deleted. Remote
  branches are kept unless
  `--delete-remote` is passed. Fast-forwards are left to `wspace update`, so the
  usual pairing is `wspace sweep && wspace update`. `--dry-run` judges up to
  eight repositories at once; a real run takes them one at a time. See ADR-0006.
- `wspace validate [--deps] [--json]` — validate the manifest without touching
  any repository. With `--deps`, also audit the release-age delay in every
  checked-out repo. A first-party JSR package is one in a scope some
  checked-out repo publishes (the `name` in its `jsr.json` or `deno.json`).
  - Deno (`deno.json`): a repo that imports a first-party package must list it
    in `minimumDependencyAge.exclude`, and `minimumDependencyAge` must not be
    `0`.
  - Bun (`bunfig.toml` with `package.json`): `minimumReleaseAge` must be set
    above `0`, and each first-party dependency must be in
    `minimumReleaseAgeExcludes` under its registry name
    (`@jsr/<scope>__<name>`; Bun does not match the import name). Repos without
    a `bunfig.toml` are not audited.

  Exits 1 on findings. A delayed first-party package fails CI on release day or
  silently resolves to the previous version.

- `wspace workspaces [--json]` — list discovered sub-workspaces with repo
  counts. `check`, `install`, and `update` accept `--workspace <name>` to scope
  the command to one sub-workspace.

## Sub-workspaces

A manifest keeps ordinary repositories and workspace repositories in separate
arrays. Workspace checkouts live in `workspacesDirectory` when it is set;
otherwise they share `repositoriesDirectory` with ordinary repositories. Both
arrays accept the same shorthand and object entry forms. A `workspaces` entry is
cloned at `<workspacesDirectory>/<name>` (or `<repositoriesDirectory>/<name>`
when unset) and must contain a valid `workspace.json` manifest; its child
repositories use that child manifest's own `repos/` directory. This makes the
checkout location deterministic without guessing whether a repository is also a
workspace.

```json
{
  "schemaVersion": 4,
  "owner": "acme",
  "workspacesDirectory": "workspaces",
  "repositories": ["shared-reference"],
  "workspaces": ["platform-workspace"]
}
```

Shorthand rules: `owner/name` overrides the top-level `owner` per entry; exactly
one slash is allowed; and `url` and `owner` are mutually exclusive on object
entries.

Use `wspace add --as-workspace` to add a workspace entry. `install` and `check`
verify that declared workspace repositories contain a valid child manifest, and
commands report ordinary repositories and workspace repositories without
collisions.

`wspace install` clones all missing entries from both arrays. A declared
workspace is validated as a Git repository containing `workspace.json`; once
present, its child repositories are resolved against that child workspace's own
`repos/` directory. `--workspace <name>` scopes operations to repositories owned
by that child workspace.

Schema v4 keeps ordinary repositories and workspace repositories in separate
arrays. This is intentional: `repositoriesDirectory` remains the source of truth
for ordinary checkout locations, and the optional `workspacesDirectory`
separates workspace checkouts when the manifest declares one. The arrays use the
same shorthand and object entry forms, and names must be unique across both
arrays.

## Local names and collisions

An ordinary repository's local checkout directory is always
`<repositoriesDirectory>/<name>`; a workspace repository's is
`<workspacesDirectory>/<name>` when configured, otherwise
`<repositoriesDirectory>/<name>`. `name` is the post-expansion label: ownership
and hosts live in URLs, never in paths. Names therefore cannot contain slashes,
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

## Agent skills

The [`wspace` agent skill](skills/wspace/SKILL.md) packages the same workspace
discipline into a loadable skill for coding agents (Claude Code, Cursor,
OpenCode, Gemini, and others). It is not a thin wrapper around the CLI — it
encodes a set of opinionated software engineering practices that apply to any
multi-repo workspace:

- **Worktree isolation as default.** The skill makes "never edit the canonical
  checkout" the only path, not an opt-in. Eliminates an entire class of "oops I
  was on main" incidents across any multi-repo setup.
- **Single-round-trip discovery.** `wspace check --json` replaces per-repo `ls`
  and `git status` probing. Fewer tool calls means faster time to the first
  useful action and less context consumed per session.
- **Pipeline with verifiable exit conditions.** Each step ends on a checkable
  artifact — a clean worktree, green CI, a merged PR — not agent reasoning about
  whether things look right.
- **Goal loop with hard boundaries.** The FRAME-SCAN-CLAIM-EXECUTE-REFLECT loop,
  with deploy, publish, and human-in-the-loop hard stops, is a reusable autonomy
  pattern for driving any multi-repo backlog to completion.
- **Token and context economy.** Batch commands into single shell calls, hand
  off plan artifacts between phases (not full conversations), and leave per-repo
  command syntax in reference files loaded on demand.

```bash
npx skills add wazootech/workspace-cli@wspace
```

The skill reads the workspace manifest and CLI the same way a human would — but
it never needs to be taught the conventions twice.

## Install

Install from JSR as the `wspace` binary:

```sh
deno install -g -A --name wspace jsr:@wazoo/workspace/cli
```

Use the `/cli` subpath export — the runnable CLI entry — not the bare
`jsr:@wazoo/workspace` package (which exposes the library and produces a no-op
`wspace` when installed globally). `-A` grants the permissions `wspace` needs;
omit it if you prefer to grant specific flags (e.g.
`--allow-read --allow-write --allow-env --allow-run=git,gh,robocopy,rmdir,rm`)
or use Prompts.

On Windows, `wspace` reads local repository state by starting Git for Windows'
`git.exe` directly (`<git>\mingw64\bin\git.exe`), skipping the launcher on
`PATH`. A restricted `--allow-run` list can add that path; without it `wspace`
uses `git`, which is slower.

If a release you just published still resolves to the previous version, Deno's
24-hour dependency age policy is holding it back. Add `--min-dep-age 0` to the
install:

```sh
deno install -g -A --name wspace --min-dep-age 0 jsr:@wazoo/workspace/cli
```

(Deno 2.9+ names the compile-time flag `--minimum-dependency-age 0`; see #135.)

Or build a local binary:

```sh
bun run build
```

Building needs Bun; `deno install` above needs a Deno runtime (v2+). The built
`wspace` binary has no runtime dependencies.

### Prebuilt binaries

A [GitHub release](https://github.com/wazootech/workspace-cli/releases) can also
carry self-contained binaries built from the tagged source. They need no Deno,
Node or Bun, only `git` on `PATH` (and `gh` for the features that call it). Not
every version has them: when the releases page lists no binary for a version,
install it from JSR as above.

| Platform            | Asset                    |
| ------------------- | ------------------------ |
| Linux x64 (glibc)   | `wspace-linux-x64`       |
| Linux arm64 (glibc) | `wspace-linux-arm64`     |
| macOS Intel         | `wspace-darwin-x64`      |
| macOS Apple silicon | `wspace-darwin-arm64`    |
| Windows x64         | `wspace-windows-x64.exe` |

Each asset has a `.sha256` file beside it. Download both and verify before
running. The commands below fetch the latest release; to pin a version, replace
`latest/download` with `download/v<version>`.

Linux (on arm64, use `wspace-linux-arm64`; on Alpine and other musl systems, use
JSR):

```sh
asset=wspace-linux-x64
base=https://github.com/wazootech/workspace-cli/releases/latest/download
curl -fsSL -O "$base/$asset" -O "$base/$asset.sha256" &&
  sha256sum -c "$asset.sha256" &&
  mkdir -p ~/.local/bin &&
  install -m 755 "$asset" ~/.local/bin/wspace
```

macOS (on an Intel Mac, use `wspace-darwin-x64`):

```sh
asset=wspace-darwin-arm64
base=https://github.com/wazootech/workspace-cli/releases/latest/download
curl -fsSL -O "$base/$asset" -O "$base/$asset.sha256" &&
  shasum -a 256 -c "$asset.sha256" &&
  mkdir -p ~/.local/bin &&
  install -m 755 "$asset" ~/.local/bin/wspace
```

Windows (PowerShell):

```powershell
$asset = "wspace-windows-x64.exe"
$base = "https://github.com/wazootech/workspace-cli/releases/latest/download"
Invoke-WebRequest "$base/$asset" -OutFile $asset -UseBasicParsing
Invoke-WebRequest "$base/$asset.sha256" -OutFile "$asset.sha256" -UseBasicParsing
$expected = (-split (Get-Content "$asset.sha256"))[0]
if ($expected -and (Get-FileHash $asset -Algorithm SHA256).Hash -eq $expected) {
  New-Item -ItemType Directory -Force "$HOME\bin" | Out-Null
  Move-Item -Force $asset "$HOME\bin\wspace.exe"
} else {
  throw "Checksum not verified: do not run $asset"
}
```

Put `~/.local/bin` or `$HOME\bin` on `PATH` if it is not there already. With the
GitHub CLI, `gh release download -R wazootech/workspace-cli -p
'wspace-linux-x64*'` fetches an asset and its checksum in one step.

The checksum comes from the same release, so it detects a damaged download, not a
tampered release. The binaries are not signed with a developer certificate or
notarized, so macOS or Windows may block a copy downloaded through a browser.

### Running without a Deno install

JSR also serves the package in Node-compatible form, which needs no Deno
installation:

```sh
npx jsr add @wazoo/workspace
node node_modules/@wazoo/workspace/src/cli.js check --json
```

JSR forwards `exports` but not `bin`, so this runs the CLI rather than putting a
`wspace` command on `PATH`; add a one-line wrapper if you want one.

## Development

```sh
bun install --frozen-lockfile --ignore-scripts
bun run ci
```

Runs `bun fmt --check`, Oxlint, `lint:imports`, `bun check`, `check:manifests`
(`package.json` and `jsr.json` agree), and `bun test` (includes integration
tests against real local git repositories). `bun run publish:dry` runs
`jsr publish --dry-run`. `bun run build && bun scripts/smoke-binary.ts ./wspace`
compiles the binary and runs it against a temporary workspace.

### Releasing

Merging a version bump to `main` publishes it to JSR (`publish.yml`). That
creates no tag and no GitHub release, so binaries are a separate step: after the
JSR publish succeeds, a person creates the release on the bump commit.

```sh
gh release create v<version> --repo wazootech/workspace-cli \
  --target <full sha of the bump commit> --title v<version> --generate-notes
```

Publishing the release runs `release-binaries.yml`. It builds each binary on a
runner of its own platform, smoke-tests it, and attaches all five with their
checksums only if every build passed.

- The tag must be `v` followed by the version in `jsr.json`.
- The tagged commit must contain the workflow, so older versions get no binaries.
- A release that a workflow creates with `GITHUB_TOKEN` starts no run. Run
  `release-binaries.yml` by hand with the tag instead.
- A manual run without a tag builds and tests every platform and attaches
  nothing.
- Assets are never overwritten. After a partial upload, delete the release's
  binary assets and run the workflow again.

## Docs

- [ADR-0002: Conservative update policy](docs/adr/0002-conservative-update-policy.md)
- [ADR-0004: The wspace command name](docs/adr/0004-wspace-command-name.md)
