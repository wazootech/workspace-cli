# Install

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

## Standalone binaries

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

## Moving from JSR

Versions up to 0.8.4 were published on JSR as `@wazoo/workspace`. They still
install, but new versions are only on npm. If you installed it with Deno,
replace it under the same name. The `/cli` at the end of the old command is no
longer needed:

```sh
deno install -g -A -f --name wspace npm:@wazootech/workspace
```
