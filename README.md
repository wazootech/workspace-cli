<p align="center">
  <a href="https://docs.wazoo.dev">
    <img src="https://wazoo.dev/assets/wazoo.svg" alt="Wazoo Worlds" width="120" />
  </a>
  <br /><br />
  Git-native CLI for the Wazoo multi-repo workspace.
  <br /><br />
  <a href="https://npmx.dev/package/@wazootech/workspace"><img src="https://img.shields.io/npm/v/@wazootech/workspace" alt="npm" /></a>
  <a href="https://npmx.dev/package/@wazootech/workspace"><img src="https://img.shields.io/npm/dm/%40wazootech%2Fworkspace" alt="npm downloads" /></a>
  <a href="https://github.com/wazootech/workspace-cli"><img src="https://img.shields.io/badge/GitHub-black?logo=github" alt="GitHub" /></a>
  <a href="https://deepwiki.com/wazootech/workspace-cli"><img src="https://deepwiki.com/badge.svg" alt="Ask DeepWiki" /></a>
</p>

# wspace — Wazoo workspace CLI

Manage many Git repositories from one `workspace.json` manifest, without
submodules. Owner: [@EthanThatOneKid](https://github.com/EthanThatOneKid)
([CODEOWNERS](.github/CODEOWNERS)).

## Install

With Node.js 22 or newer:

```sh
npm install -g @wazootech/workspace
```

Use the full package name. The `wspace` package on npm is someone else's tool.

For Bun, Deno, one-off runs and standalone binaries, see
[Install](docs/install.md).

## Quick start

```sh
wspace init          # create workspace.json in an empty directory
wspace add acme/api  # add a repository to it
wspace install       # clone what is missing
wspace check         # show the state of every checkout
```

Use `wspace` when a change spans repositories or you need to check the whole
workspace. Scripts and agents should use `wspace check --json`.

## Commands

| Command                                     | What it does                                   |
| ------------------------------------------- | ---------------------------------------------- |
| [`check`](docs/commands.md#check)           | Report each checkout's state. Changes nothing. |
| [`update`](docs/commands.md#update)         | Fast-forward clean default branches.           |
| [`sweep`](docs/commands.md#sweep)           | Remove worktrees whose branches are merged.    |
| [`init`](docs/commands.md#init)             | Create a manifest.                             |
| [`install`](docs/commands.md#install)       | Clone missing repositories.                    |
| [`add`](docs/commands.md#add)               | Add a manifest entry.                          |
| [`remove`](docs/commands.md#remove)         | Delete a manifest entry. Keeps the checkout.   |
| [`retire`](docs/commands.md#retire)         | Archive and transfer a GitHub repository.      |
| [`path`](docs/commands.md#path)             | Print a checkout's absolute path.              |
| [`validate`](docs/commands.md#validate)     | Check the manifest.                            |
| [`workspaces`](docs/commands.md#workspaces) | List sub-workspaces.                           |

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

`update` only fetches and fast-forwards. It never resets, rebases, stashes or
rewrites history. Do feature work in a linked worktree (`git worktree add`),
then run `wspace sweep` after it merges.

## Docs

- [Commands](docs/commands.md): every flag and status
- [Manifest](docs/manifest.md): fields, sub-workspaces, tags, local checkouts
- [Install](docs/install.md): other runtimes, binaries, moving from JSR
- Decisions:
  [update policy](docs/adr/0002-conservative-update-policy.md),
  [command name](docs/adr/0004-wspace-command-name.md),
  [npm publishing](docs/adr/0008-publish-on-npm.md)

## Development

With Bun, set up, build and test:

```sh
bun install --frozen-lockfile --ignore-scripts && bun run build && bun run ci
```

`bun run ci` runs format, lint, type and test checks, including integration
tests against real local Git repositories. `bun run check:package` builds the
npm package and tries it on Node, Bun and Deno, so it needs all three. To
release, change `version` in `package.json`; merging that to `main` publishes
it.
