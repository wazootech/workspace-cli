/** usage prints the command list, options and examples for wspace. */
export function usage(): void {
  console.log(`workspace-cli (wspace)

Usage:
  wspace check [--json] [--workspace <name>] [--tags <list>] [--strict]
  wspace init [--local] [--host <host>] [--owner <owner>] [--dry-run] [<repo...>]
  wspace install [<repo...>] [--parallel [--forks <N>]] [--json] [--workspace <name>] [--tags <list>] [--dry-run] [--force]
  wspace i [<repo...>] [--parallel [--forks <N>]] [--json] [--workspace <name>] [--tags <list>] [--dry-run] [--force]  (alias for install)
  wspace add [<name>] [--local] [--url <url>] [--name <n>] [--as-workspace] [--create] [--visibility <public|private>] [--dry-run]
  wspace remove <repo> [--dry-run]
  wspace retire <repo> --to <org> [--dry-run] [-y] [--json]
  wspace path <query> [--json] [--workspace <name>]
  wspace update [--json] [--workspace <name>] [--tags <list>] [--dry-run]
  wspace sweep [--dry-run] [--json] [--delete-remote] [--force] [--strict]
              [--offline] [--workspace <name>] [--tags <list>]
  wspace workspaces [--json]
  wspace validate [--strict] [--deps] [--json]

Options:
  --manifest <path>   Manifest path override (default: auto-detected by walking
                        up from cwd for workspace.json)
  --host <host>       init: hostname for shorthand expansion (default: github.com)
  --local             init/add: register local checkouts without a remote
  --owner <owner>     init: owner for shorthand entries
  --url <url>         add: explicit clone URL (writes an object entry)
  --name <n>          add: local name when using --url (defaults to URL basename)
  --create            add: create a missing GitHub repository before adding
  --visibility <v>    add: visibility used with --create (private|public; default private)
  --json              Machine-readable output
  --to <org>          retire: archive and transfer to this GitHub organization
  -y, --yes           retire: skip the prompt; an agent needs a person's
                      approval first
  --dry-run           Preview write operations; changes nothing on disk or on a remote
  --workspace <name>  Scope command to a specific sub-workspace (by name)
  --parallel          install: clone up to four repositories at once
  --forks <N>         install: set the parallel clone limit (positive integer)
  --tags <list>       Require all comma-separated tags (repeatable)
  --delete-remote     sweep: also delete origin/<branch> (default: keep remotes)
  --force             sweep: override the merge-proof and clean-tree gates;
                      install: clear empty placeholder dirs that block a clone
  --strict            sweep: exit non-zero on refusals, not only on failures
                      check: exit non-zero on stray (unmanaged) entries too
                      validate: exit non-zero on manifest warnings
  --offline           sweep: prove merges from local refs only; never call gh
  --deps              validate: also check the Deno and Bun release-age delay
  --as-workspace       add: place the entry in the workspaces array and require a child manifest

Sweep Command:
  sweep               Remove every linked worktree whose branch is already
                      merged, workspace-wide. Discovers worktrees from
                      git (no on-disk convention) and keeps any branch with
                      no proven, merged work. Refusals are reported, not fatal.

Path Command:
  path                Fuzzy-find a workspace directory. A declared checkout named
                        exactly <query> wins: cd "$(wspace path workspace-cli)"

Sub-workspaces:
  workspaces         Lists discovered sub-workspaces with repo counts.`);
}
