# Manifest

`workspace.json` is the only manifest file name. The JSON Schema is
[`schema/manifest.schema.json`](../schema/manifest.schema.json), served at
<https://wspace.wazoo.dev/schema.json> for editors:

```json
{ "$schema": "https://wspace.wazoo.dev/schema.json", "schemaVersion": 4 }
```

The old address, `https://wazootech.github.io/workspace-cli/schema.json`, still
serves a copy. Every other path there redirects to `wspace.wazoo.dev`.

`wspace` checks manifests with the same rules. It warns about a field the schema
doesn't have, ignores it and suggests the closest known one. To fail CI on that,
run `wspace validate --strict`.

## Entries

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

- An entry is a shorthand string or an object. `owner/name` overrides the
  top-level `owner`; exactly one slash is allowed.
- On an object, `url` and `owner` are mutually exclusive.
- An object can have a `description`. `wspace check` shows it in the table and in
  `--json` output.
- `repositoriesDir` is an alias for `repositoriesDirectory` and wins if both are
  set. The default is `repos`.

## Sub-workspaces

A `workspaces` entry is a repository with its own `workspace.json`. It is checked
out at `<workspacesDirectory>/<name>`, or `<repositoriesDir>/<name>` when that is
unset. Its own repositories follow its manifest's `repositoriesDir` (default
`repos/`).

- Add one with `wspace add --as-workspace`.
- `wspace install` clones missing entries from both arrays. `install` and `check`
  verify that each workspace has a valid child manifest.
- `--workspace <name>` works on that child's repositories only.
- Names must be unique across both arrays in each manifest.

## Tags

Add `tags` to an object entry to group checkouts. Shorthand entries have none.

```json
{
  "schemaVersion": 4,
  "repositories": [
    { "name": "api", "owner": "acme", "tags": ["backend", "memory"] },
    { "name": "worker", "owner": "acme", "tags": ["backend"] }
  ]
}
```

Use `--tags` with `check`, `install`, `update` or `sweep`. A checkout must match
every tag. Separate tags with commas or repeat the flag.

```sh
wspace check --tags backend --json            # api and worker, tags in the output
wspace update --tags backend,memory --dry-run # api only
```

- Tags are case-sensitive, and can't be blank or contain a comma.
- A workspace's tags apply only to its own checkout. Install it first so its
  child manifest is available.
- Tag filters leave out the workspace root and unmanaged checkouts.
- `--workspace <name>` narrows the selection further.

## Local checkouts

For checkouts with no remote, use `--local` with `init` or `add`.

```sh
wspace init --local notes
git init repos/notes
git init repos/tools
wspace add tools --local
wspace check
```

Each entry looks like `{ "name": "notes", "local": true }`. It uses the
configured checkout directory and ignores the workspace owner. Omit `url`,
`owner` and `host`.

- `check` reports it `CLEAN` with no uncommitted or untracked files, or `MISSING`.
  Restore a missing one yourself.
- `install` clones everything else, including child workspaces, then exits `1`.
- `update` skips it.
- `sweep` never removes it, even with `--force`. A local entry that is a linked
  worktree of another repository reports `SKIP_LOCAL`.

## Names and collisions

A checkout's folder is its directory plus `name`, the label after shorthand
expansion. Owners and hosts live in URLs, never in paths, so a name can't contain
slashes, backslashes or path traversal.

Two entries conflict only if they resolve to the same path, such as a shorthand
and another entry's expanded name. Different workspaces can reuse a name:
`./workspaces/wazootech/repos/memory` and `./repos/memory` can coexist.

To use a different folder name, write the explicit form:

```json
{
  "name": "wazootech__memsdk",
  "url": "https://github.com/wazootech/memsdk.git"
}
```

## Older manifests

`wspace.json`, `repos.json` and YAML manifests are no longer read. Rename the file
to `workspace.json`, and convert YAML to JSON.
